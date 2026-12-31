import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const MAIN = join(REPO_ROOT, "src/main.ts");
const MCP_TIMEOUT = 5000;
const PROCESS_TIMEOUT = 15_000;

type Captured = { stdout: string; stderr: string; exitCode: number };

async function run(
  argv: string[],
  options: { cwd: string; env: Record<string, string>; timeout?: number },
): Promise<Captured> {
  const child = Bun.spawn(argv, {
    cwd: options.cwd,
    env: options.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeoutMs = options.timeout ?? PROCESS_TIMEOUT;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out after ${timeoutMs}ms running ${argv.join(" ")}`));
    }, timeoutMs);
  });
  try {
    const [stdout, stderr, exitCode] = await Promise.race([
      Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]),
      timeout,
    ]);
    return { stdout, stderr, exitCode };
  } finally {
    clearTimeout(timer);
  }
}

function environment(boardHome: string, home: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    BOARD_HOME: boardHome,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...extra,
  };
}

function git(repo: string, env: Record<string, string>, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repo,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  const stdout = new TextDecoder().decode(result.stdout).trim();
  const stderr = new TextDecoder().decode(result.stderr).trim();
  if (result.exitCode !== 0) throw new Error(stderr || `git ${args.join(" ")} failed (${result.exitCode})`);
  return stdout;
}

async function makeRepo(parent: string, env: Record<string, string>): Promise<string> {
  const repo = join(parent, "repo");
  await mkdir(repo, { recursive: true });
  git(repo, env, "init", "-q", "-b", "main");
  git(repo, env, "config", "user.name", "Test Developer");
  git(repo, env, "config", "user.email", "dev@example.test");
  await writeFile(join(repo, "README.md"), "# Fixture\n");
  git(repo, env, "add", "README.md");
  git(repo, env, "commit", "-q", "-m", "Initial");
  return repo;
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = server.port;
  server.stop(true);
  if (port === undefined) throw new Error("Couldn't allocate a free port.");
  return port;
}

function releasePlatform(): string {
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64";
  if (process.platform === "linux" && process.arch === "arm64") return "linux-arm64";
  if (process.platform === "darwin" && process.arch === "arm64") return "darwin-arm64";
  throw new Error(`install tests need a platform install.sh supports, not ${process.platform}-${process.arch}.`);
}

const ARCHIVE = `board-${releasePlatform()}.tar.gz`;

type FixtureBoardOptions = { restartLog?: string; restartProbe?: string; restartFailMarker?: string };

function fixtureBoardScript(version: string, options: FixtureBoardOptions = {}): string {
  let restart = "";
  if (options.restartLog) {
    const log = JSON.stringify(options.restartLog);
    const lines = ['if [ "$1" = "restart" ]; then', `  printf '%s\\n' "$*" >> ${log}`];
    if (options.restartProbe)
      lines.push(
        `  if [ -e ${JSON.stringify(options.restartProbe)} ]; then echo old-present >> ${log}; else echo old-missing >> ${log}; fi`,
      );
    if (options.restartFailMarker)
      lines.push(
        `  if [ -e ${JSON.stringify(options.restartFailMarker)} ]; then echo "fixture restart failed" >&2; exit 1; fi`,
      );
    lines.push("  exit 0", "fi");
    restart = `${lines.join("\n")}\n`;
  }
  return `#!/bin/sh
if [ "$1" = "version" ]; then echo ${version}; exit 0; fi
${restart}exit 1
`;
}

/** Lays out an installed board layout at `<install>/versions/<version>/board` with `bin/board` linked to it. */
async function installFixture(install: string, version: string, options: FixtureBoardOptions = {}): Promise<void> {
  const versionDir = join(install, "versions", version);
  await mkdir(versionDir, { recursive: true });
  await mkdir(join(install, "bin"), { recursive: true });
  const board = join(versionDir, "board");
  await writeFile(board, fixtureBoardScript(version, options), { mode: 0o755 });
  await rm(join(install, "bin", "board"), { force: true });
  await symlink(board, join(install, "bin", "board"));
}

/** A release archive whose `board` reports its version and records `restart` calls. */
async function releaseArchive(
  version: string,
  options: FixtureBoardOptions = {},
): Promise<{ archive: Uint8Array; checksum: string }> {
  const dir = await mkdtemp(join(tmpdir(), "board-release-fixture-"));
  try {
    await writeFile(join(dir, "board"), fixtureBoardScript(version, options), { mode: 0o755 });
    const archivePath = join(dir, ARCHIVE);
    const tar = Bun.spawnSync(["tar", "czf", archivePath, "-C", dir, "board"], { stdout: "pipe", stderr: "pipe" });
    if (tar.exitCode !== 0) throw new Error("Couldn't build the test release archive.");
    const archive = new Uint8Array(await Bun.file(archivePath).arrayBuffer());
    return { archive, checksum: createHash("sha256").update(archive).digest("hex") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs the CLI from source as an installed binary, with a mocked release version and Bun.main not ending in .ts. */
async function updateRunner(caseDir: string): Promise<string[]> {
  const preload = join(caseDir, "mock-version.ts");
  await writeFile(
    preload,
    [
      "Bun.plugin({",
      '  name: "mock-version",',
      "  setup(build) {",
      "    build.onLoad({ filter: /src\\/cli\\/version\\.ts$/ }, () => ({",
      "      contents: 'export const VERSION = \"0.2.0\"; export async function latest() { return undefined; }',",
      '      loader: "ts",',
      "    }));",
      "  },",
      "});",
      "",
    ].join("\n"),
  );
  const wrapper = join(caseDir, "board.mjs");
  await writeFile(wrapper, `await import(${JSON.stringify(MAIN)});\n`);
  return [process.execPath, "--preload", preload, wrapper];
}

async function reserveBoardPort(boardHome: string, name: string, configPath: string): Promise<number> {
  const port = await freePort();
  const dir = join(boardHome, "workspaces", name);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, "board.json"), `${JSON.stringify({ file: configPath, port }, null, 2)}\n`);
  return port;
}

async function waitFor<T>(
  check: () => T | undefined | Promise<T | undefined>,
  description: string,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) {
      const detail = last instanceof Error ? `: ${last.message}` : "";
      throw new Error(`Timed out waiting for ${description}${detail}`);
    }
    await Bun.sleep(25);
  }
}

async function processAlive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = await Bun.file(`/proc/${pid}/stat`)
    .text()
    .catch(() => "");
  if (stat) {
    const end = stat.lastIndexOf(")");
    const state = end >= 0 ? stat.slice(end + 2, end + 3) : "";
    if (state === "Z" || state === "X") return false;
  }
  return true;
}

async function waitForExit(pid: number, timeoutMs = 5000): Promise<void> {
  await waitFor(async () => ((await processAlive(pid)) ? undefined : true), `process ${pid} to exit`, timeoutMs);
}

async function killIfAlive(pid: number): Promise<void> {
  if (!(await processAlive(pid))) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  await waitFor(async () => ((await processAlive(pid)) ? undefined : true), `process ${pid} to exit`, 2000).catch(
    () => {},
  );
  if (await processAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

type Health = {
  name: string;
  pid: number;
  port: number;
  ready: boolean;
  settings?: {
    manager: { name: string; model: string; thinking: string };
    workers: { name: string; model: string; thinking: string }[];
  };
  warnings?: string[];
};

async function health(base: string, token: string): Promise<Health> {
  const response = await fetch(`${base}/board`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(MCP_TIMEOUT),
  });
  if (!response.ok) throw new Error(`GET /board answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as Health;
}

async function mcpCall(url: string, name: string, args: Record<string, unknown> = {}) {
  const request = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const response = await fetch(request, { signal: AbortSignal.timeout(MCP_TIMEOUT) });
  const raw = await response.text();
  if (!response.ok) throw new Error(`MCP ${name} answered ${response.status}: ${raw}`);
  const line = raw.split("\n").find((candidate) => candidate.startsWith("data:"));
  const payload = JSON.parse((line ? line.slice(5) : raw).trim()) as {
    result?: { content?: { text?: string }[]; isError?: boolean };
    error?: { message?: string };
  };
  if (payload.error) throw new Error(payload.error.message ?? JSON.stringify(payload.error));
  return {
    text: (payload.result?.content ?? []).map((block) => block.text ?? "").join("\n"),
    isError: payload.result?.isError === true,
  };
}

async function spawnServer(
  configPath: string,
  port: number,
  env: Record<string, string>,
  preload?: string,
): Promise<{ process: ReturnType<typeof Bun.spawn>; output: () => Promise<{ stdout: string; stderr: string }> }> {
  const argv = [
    process.execPath,
    ...(preload ? ["--preload", preload] : []),
    MAIN,
    "serve",
    configPath,
    "--port",
    String(port),
  ];
  const child = Bun.spawn(argv, { cwd: REPO_ROOT, env, stdout: "pipe", stderr: "pipe" });
  let stdout = "";
  let stderr = "";
  const stdoutDone = new Response(child.stdout).text().then((text) => {
    stdout = text;
  });
  const stderrDone = new Response(child.stderr).text().then((text) => {
    stderr = text;
  });
  return {
    process: child,
    output: async () => {
      await Promise.all([stdoutDone, stderrDone]);
      return { stdout, stderr };
    },
  };
}

async function waitUntilReady(
  base: string,
  tokenPath: string,
  child: ReturnType<typeof Bun.spawn>,
  output: () => Promise<{ stdout: string; stderr: string }>,
): Promise<{ token: string; health: Health }> {
  return await waitFor(async () => {
    if (child.exitCode !== null) {
      const { stdout, stderr } = await output();
      throw new Error(`Board exited early (${child.exitCode}): ${stderr || stdout}`);
    }
    const token = await Bun.file(tokenPath)
      .text()
      .then((text) => text.trim())
      .catch(() => "");
    if (!token) return undefined;
    const snapshot = await health(base, token).catch(() => undefined);
    if (!snapshot?.ready) return undefined;
    return { token, health: snapshot };
  }, "Board health ready");
}

function preloadFiles(caseDir: string) {
  return {
    fakeProvider: join(caseDir, "fake-provider.ts"),
    preload: join(caseDir, "preload.ts"),
    modelLog: join(caseDir, "model-requests.ndjson"),
    vmRoot: join(caseDir, "fake-vm"),
    fauxPath: join(REPO_ROOT, "node_modules/@earendil-works/pi-ai/dist/providers/faux.js"),
  };
}

describe("CLI lifecycle", () => {
  setDefaultTimeout(30_000);

  test("first registration keeps its URL and pages across repeated start and restart", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-first-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "lifecycle-first";
    const workspace = join(boardHome, "workspaces", name);
    let pid: number | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      await writeFile(
        configPath,
        `name: ${name}
cwd: ${JSON.stringify(repo)}
manager:
  model: openai/gpt-4.1
  thinking: off
workers: {}
`,
      );
      expect(await Bun.file(join(workspace, "board.json")).exists()).toBe(false);
      const start = await run([process.execPath, MAIN, "start", configPath], { cwd: REPO_ROOT, env });
      expect(start.exitCode).toBe(0);
      const url = start.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)?.[1];
      if (!url) throw new Error(`No MCP URL: ${start.stdout} ${start.stderr}`);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      const registered = JSON.parse(await readFile(join(workspace, "board.json"), "utf8")) as {
        file: string;
        port: number;
      };
      expect(registered.file).toBe(configPath);
      expect(url).toBe(`http://127.0.0.1:${registered.port}/mcp`);
      expect((await mcpCall(url, "view")).isError).toBe(false);
      const written = await mcpCall(url, "page_write", {
        path: "restart-probe",
        content: "# Persisted\n\nSaved before restart.",
      });
      expect(written.isError).toBe(false);
      const again = await run([process.execPath, MAIN, "start", configPath], { cwd: REPO_ROOT, env });
      expect(again.exitCode).toBe(0);
      expect(again.stdout).toContain(url);
      expect(Number((await readFile(join(workspace, "pid"), "utf8")).trim())).toBe(pid);
      const firstPid = pid;
      const restart = await run([process.execPath, MAIN, "restart", name], { cwd: REPO_ROOT, env });
      expect(restart.exitCode).toBe(0);
      await waitForExit(firstPid);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      expect(pid).not.toBe(firstPid);
      const after = JSON.parse(await readFile(join(workspace, "board.json"), "utf8")) as { file: string; port: number };
      expect(after).toEqual(registered);
      const page = await mcpCall(url, "page_read", { path: "restart-probe" });
      expect(page.isError).toBe(false);
      expect(page.text).toContain("Saved before restart.");
      const stop = await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env });
      expect(stop.exitCode).toBe(0);
      await waitForExit(pid);
      pid = undefined;
    } finally {
      const lastPid = Number(await readFile(join(workspace, "pid"), "utf8").catch(() => ""));
      if (pid !== undefined) await killIfAlive(pid);
      if (Number.isInteger(lastPid) && lastPid > 0 && lastPid !== pid) await killIfAlive(lastPid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("a second process cannot own the same Board on another port, and restart after it exits works", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-lock-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "lifecycle-lock";
    const workspace = join(boardHome, "workspaces", name);
    let leftoverPid: number | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      await writeFile(
        configPath,
        `name: ${name}
cwd: ${JSON.stringify(repo)}
manager:
  model: openai/gpt-4.1
  thinking: off
workers: {}
`,
      );

      const port = await reserveBoardPort(boardHome, name, configPath);
      const start = await run([process.execPath, MAIN, "start", configPath], { cwd: REPO_ROOT, env });
      expect(start.exitCode).toBe(0);
      const started = start.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:(\d+))\/mcp/);
      expect(started).not.toBeNull();
      const base = started?.[1] ?? "";
      const token = (await readFile(join(workspace, "token"), "utf8")).trim();
      const firstPid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      leftoverPid = firstPid;
      const firstHealth = await health(base, token);
      expect(firstHealth.ready).toBe(true);
      expect(firstHealth.pid).toBe(firstPid);

      const secondPort = await freePort();
      expect(secondPort).not.toBe(port);
      const second = await run([process.execPath, MAIN, "serve", configPath, "--port", String(secondPort)], {
        cwd: REPO_ROOT,
        env,
      });
      expect(second.exitCode).toBe(1);
      expect(second.stderr).toContain("already runs in another process");

      expect(Number((await readFile(join(workspace, "pid"), "utf8")).trim())).toBe(firstPid);
      expect((await readFile(join(workspace, "token"), "utf8")).trim()).toBe(token);
      const stillRunning = await health(base, token);
      expect(stillRunning.ready).toBe(true);
      expect(stillRunning.pid).toBe(firstPid);

      // Keep a real overview and page subscription open throughout restart, as the TUI does.
      const headers = { authorization: `Bearer ${token}` };
      const overview = await fetch(`${base}/board/overview`, { headers });
      const page = await fetch(`${base}/board/detail?kind=page&path=restart-probe`, { headers });
      expect(overview.ok).toBe(true);
      expect(page.ok).toBe(true);
      const overviewReader = overview.body?.getReader();
      const pageReader = page.body?.getReader();
      if (!overviewReader || !pageReader) throw new Error("Observation response has no body.");
      expect((await overviewReader.read()).done).toBe(false);
      expect((await pageReader.read()).done).toBe(false);

      const restarting = run([process.execPath, MAIN, "restart", name], { cwd: REPO_ROOT, env });
      const [overviewEnd, pageEnd, restart] = await Promise.all([overviewReader.read(), pageReader.read(), restarting]);
      expect(overviewEnd.done).toBe(true);
      expect(pageEnd.done).toBe(true);
      expect(restart.exitCode).toBe(0);
      expect(restart.stdout).toContain(`${name} restarted.`);
      await waitForExit(firstPid);
      const restartedPid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      leftoverPid = restartedPid;
      const restartedToken = (await readFile(join(workspace, "token"), "utf8")).trim();
      expect(restartedPid).not.toBe(firstPid);
      expect(restartedToken).not.toBe(token);
      const restartedHealth = await health(base, restartedToken);
      expect(restartedHealth.ready).toBe(true);
      expect(restartedHealth.pid).toBe(restartedPid);
      expect(restartedHealth.port).toBe(port);

      const finalStop = await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env });
      expect(finalStop.exitCode).toBe(0);
      await waitForExit(restartedPid);
      leftoverPid = undefined;
    } finally {
      if (leftoverPid === undefined) {
        const pid = Number(
          await readFile(join(workspace, "pid"), "utf8")
            .then((text) => text.trim())
            .catch(() => ""),
        );
        if (Number.isInteger(pid) && pid > 0) leftoverPid = pid;
      }
      if (leftoverPid !== undefined) await killIfAlive(leftoverPid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("a failed reload keeps the existing configuration active", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-reload-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "lifecycle-reload";
    const workspace = join(boardHome, "workspaces", name);
    let pid: number | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      const original = `name: ${name}
cwd: ${JSON.stringify(repo)}
manager:
  model: openai/gpt-4.1
  thinking: off
workers:
  reviewer:
    model: openai/gpt-4.1
    thinking: off
    role: Review changes.
`;
      await writeFile(configPath, original);
      await reserveBoardPort(boardHome, name, configPath);

      const start = await run([process.execPath, MAIN, "start", configPath], { cwd: REPO_ROOT, env });
      expect(start.exitCode).toBe(0);
      const started = start.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:\d+)(\/mcp)/);
      expect(started).not.toBeNull();
      const base = started?.[1] ?? "";
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      const token = (await readFile(join(workspace, "token"), "utf8")).trim();
      const before = await health(base, token);
      expect(before.ready).toBe(true);
      expect(before.settings?.manager.model).toBe("openai/gpt-4.1");
      expect(before.settings?.workers.map((worker) => worker.name)).toEqual(["reviewer"]);

      await writeFile(
        configPath,
        `name: ${name}
cwd: ${JSON.stringify(repo)}
manager:
  model: openai/gpt-4.1-mini
  thinking: off
workers:
  reviewer:
    model: openai/gpt-4.1
    thinking: off
    role: Review changes.
  engineer:
    model: openai/definitely-not-a-model
    thinking: off
    role: Implement changes.
`,
      );
      const reload = await run([process.execPath, MAIN, "reload", name], { cwd: REPO_ROOT, env });
      expect(reload.exitCode).toBe(1);
      expect(reload.stderr).toContain("kept its configuration");
      expect(reload.stderr).toContain("definitely-not-a-model");

      const after = await health(base, token);
      expect(after.ready).toBe(true);
      expect(after.pid).toBe(pid);
      expect(after.settings).toEqual(before.settings);
      expect(after.warnings).toEqual(before.warnings);
      const view = await mcpCall(`${base}/mcp`, "view");
      expect(view.isError).toBe(false);
      expect(view.text).toContain("No rooms.");

      const status = await run([process.execPath, MAIN, "status", name], { cwd: REPO_ROOT, env });
      expect(status.exitCode).toBe(0);
      expect(status.stdout).toContain("Manager: openai/gpt-4.1 (off)");
      expect(status.stdout).toContain("reviewer: openai/gpt-4.1 (off)");
      expect(status.stdout).not.toContain("engineer");

      const stop = await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env });
      expect(stop.exitCode).toBe(0);
      await waitForExit(pid);
      pid = undefined;
    } finally {
      if (pid === undefined) {
        const leftover = Number(
          await readFile(join(workspace, "pid"), "utf8")
            .then((text) => text.trim())
            .catch(() => ""),
        );
        if (Number.isInteger(leftover) && leftover > 0) pid = leftover;
      }
      if (pid !== undefined) await killIfAlive(pid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("start refuses a name already registered to another configuration file", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-dup-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "lifecycle-dup";
    const workspace = join(boardHome, "workspaces", name);
    let pid: number | undefined;
    try {
      const repoA = await makeRepo(join(caseDir, "a"), env);
      const repoB = await makeRepo(join(caseDir, "b"), env);
      const configA = join(caseDir, "a", "board.yaml");
      const configB = join(caseDir, "b", "board.yaml");
      const config = (cwd: string) =>
        `name: ${name}\ncwd: ${JSON.stringify(cwd)}\nmanager:\n  model: openai/gpt-4.1\n  thinking: off\nworkers: {}\n`;
      await writeFile(configA, config(repoA));
      await writeFile(configB, config(repoB));

      const first = await run([process.execPath, MAIN, "start", configA], { cwd: REPO_ROOT, env });
      expect(first.exitCode).toBe(0);
      const url = first.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)?.[1];
      if (!url) throw new Error(`No MCP URL: ${first.stdout} ${first.stderr}`);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      const token = (await readFile(join(workspace, "token"), "utf8")).trim();

      const other = await run([process.execPath, MAIN, "start", configB], { cwd: REPO_ROOT, env });
      expect(other.exitCode).toBe(1);
      expect(other.stderr).toContain(`already registered to ${configA}`);
      const registered = JSON.parse(await readFile(join(workspace, "board.json"), "utf8")) as { file: string };
      expect(registered.file).toBe(configA);
      const still = await health(url.replace(/\/mcp$/, ""), token);
      expect(still.ready).toBe(true);
      expect(still.pid).toBe(pid);

      // The same file through its directory spelling is the same registration.
      const byDir = await run([process.execPath, MAIN, "start", join(caseDir, "a")], { cwd: REPO_ROOT, env });
      expect(byDir.exitCode).toBe(0);
      expect(byDir.stdout).toContain(url);

      expect((await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(pid);
      pid = undefined;
    } finally {
      if (pid !== undefined) await killIfAlive(pid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("start --port uses the chosen port, keeps it while running, and re-registers a stopped Board", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-port-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "lifecycle-port";
    const workspace = join(boardHome, "workspaces", name);
    let pid: number | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      await writeFile(
        configPath,
        `name: ${name}\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: openai/gpt-4.1\n  thinking: off\nworkers: {}\n`,
      );
      const firstPort = await freePort();
      const started = await run([process.execPath, MAIN, "start", configPath, "--port", String(firstPort)], {
        cwd: REPO_ROOT,
        env,
      });
      expect(started.exitCode).toBe(0);
      expect(started.stdout).toContain(`MCP: http://127.0.0.1:${firstPort}/mcp`);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      expect(JSON.parse(await readFile(join(workspace, "board.json"), "utf8")).port).toBe(firstPort);

      const secondPort = await freePort();
      expect(secondPort).not.toBe(firstPort);
      const whileRunning = await run([process.execPath, MAIN, "start", configPath, "--port", String(secondPort)], {
        cwd: REPO_ROOT,
        env,
      });
      expect(whileRunning.exitCode).toBe(1);
      expect(whileRunning.stderr).toContain(`is running on port ${firstPort}`);
      expect(JSON.parse(await readFile(join(workspace, "board.json"), "utf8")).port).toBe(firstPort);

      const invalid = await run([process.execPath, MAIN, "start", configPath, "--port", "nope"], {
        cwd: REPO_ROOT,
        env,
      });
      expect(invalid.exitCode).toBe(1);
      expect(invalid.stderr).toContain("Port must be a number");

      expect((await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(pid);

      const restarted = await run([process.execPath, MAIN, "start", configPath, "--port", String(secondPort)], {
        cwd: REPO_ROOT,
        env,
      });
      expect(restarted.exitCode).toBe(0);
      expect(restarted.stdout).toContain(`MCP: http://127.0.0.1:${secondPort}/mcp`);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      expect(JSON.parse(await readFile(join(workspace, "board.json"), "utf8")).port).toBe(secondPort);

      expect((await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(pid);
      pid = undefined;
    } finally {
      if (pid !== undefined) await killIfAlive(pid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("restart --all restarts running Boards and leaves stopped ones stopped", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-restart-all-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const repo = await makeRepo(caseDir, env);
    const configPath = (name: string) =>
      `name: ${name}\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: openai/gpt-4.1\n  thinking: off\nworkers: {}\n`;
    const names = ["restart-one", "restart-two"] as const;
    const pids = new Map<string, number>();
    try {
      for (const name of names) {
        const config = join(caseDir, `${name}.yaml`);
        await writeFile(config, configPath(name));
        expect((await run([process.execPath, MAIN, "start", config], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
        pids.set(name, Number((await readFile(join(boardHome, "workspaces", name, "pid"), "utf8")).trim()));
      }
      expect((await run([process.execPath, MAIN, "stop", names[1]], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(pids.get(names[1]) as number);
      const stoppedPid = pids.get(names[1]) as number;
      const before = pids.get(names[0]) as number;

      const restarted = await run([process.execPath, MAIN, "restart", "--all"], { cwd: REPO_ROOT, env });
      expect(restarted.exitCode).toBe(0);
      expect(restarted.stdout).toContain(`${names[0]} restarted.`);
      expect(restarted.stdout).not.toContain(names[1]);
      await waitForExit(before);
      const after = Number((await readFile(join(boardHome, "workspaces", names[0], "pid"), "utf8")).trim());
      expect(after).not.toBe(before);
      pids.set(names[0], after);
      expect(await Bun.file(join(boardHome, "workspaces", names[1], "pid")).exists()).toBe(false);
      const status = await run([process.execPath, MAIN, "status", names[1]], { cwd: REPO_ROOT, env });
      expect(status.stdout).toContain("stopped");
      expect(stoppedPid).toBeGreaterThan(0);
      expect((await run([process.execPath, MAIN, "stop", names[0]], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(after);
      pids.delete(names[0]);
    } finally {
      for (const pid of pids.values()) await killIfAlive(pid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("update refuses an older target while a Board is registered and leaves it running", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-update-refuse-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "update-refuse";
    const workspace = join(boardHome, "workspaces", name);
    const install = join(caseDir, "install");
    let pid: number | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      await writeFile(
        configPath,
        `name: ${name}\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: openai/gpt-4.1\n  thinking: off\nworkers: {}\n`,
      );
      const started = await run([process.execPath, MAIN, "start", configPath], { cwd: REPO_ROOT, env });
      expect(started.exitCode).toBe(0);
      const url = started.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)?.[1];
      if (!url) throw new Error(`No MCP URL: ${started.stdout} ${started.stderr}`);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      expect((await mcpCall(url, "page_write", { path: "kept", content: "Still here." })).isError).toBe(false);
      const registered = await readFile(join(workspace, "board.json"), "utf8");
      await installFixture(install, "0.2.0");
      const prefix = await updateRunner(caseDir);

      const refused = await run([...prefix, "update", "0.1.0"], {
        cwd: REPO_ROOT,
        // Refusal must happen before any installer or release request: point them at a closed loopback port.
        env: {
          ...env,
          BOARD_INSTALL: install,
          BOARD_INSTALLER: "http://127.0.0.1:1/install.sh",
          BOARD_RELEASES: "http://127.0.0.1:1/download",
          BOARD_RELEASES_API: "http://127.0.0.1:1/releases",
        },
      });
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr).toContain("Refusing to switch from board 0.2.0 to older board 0.1.0");
      expect(refused.stderr).toContain(name);
      expect(refused.stderr).toContain("Nothing was changed");
      expect(await readFile(join(workspace, "board.json"), "utf8")).toBe(registered);
      expect(await readdir(join(install, "versions"))).toEqual(["0.2.0"]);
      expect((await run([join(install, "bin", "board"), "version"], { cwd: REPO_ROOT, env })).stdout.trim()).toBe(
        "0.2.0",
      );
      const token = (await readFile(join(workspace, "token"), "utf8")).trim();
      const still = await health(url.replace(/\/mcp$/, ""), token);
      expect(still.ready).toBe(true);
      expect(still.pid).toBe(pid);
      expect((await mcpCall(url, "page_read", { path: "kept" })).text).toContain("Still here.");

      expect((await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(pid);
      pid = undefined;
    } finally {
      if (pid !== undefined) await killIfAlive(pid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("update installs a newer release, restarts only running Boards, and leaves them running when install fails", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-update-run-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home, { OPENAI_API_KEY: "test-key-not-real" });
    const name = "update-live";
    const stopped = "update-stopped";
    const workspace = join(boardHome, "workspaces", name);
    const install = join(caseDir, "install");
    const restartLog = join(caseDir, "restart.log");
    let pid: number | undefined;
    let server: ReturnType<typeof Bun.serve> | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      await writeFile(
        configPath,
        `name: ${name}\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: openai/gpt-4.1\n  thinking: off\nworkers: {}\n`,
      );
      const started = await run([process.execPath, MAIN, "start", configPath], { cwd: REPO_ROOT, env });
      expect(started.exitCode).toBe(0);
      const url = started.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:\d+\/mcp)/)?.[1];
      if (!url) throw new Error(`No MCP URL: ${started.stdout} ${started.stderr}`);
      pid = Number((await readFile(join(workspace, "pid"), "utf8")).trim());
      const stoppedWorkspace = join(boardHome, "workspaces", stopped);
      await mkdir(stoppedWorkspace, { recursive: true, mode: 0o700 });
      await writeFile(
        join(stoppedWorkspace, "board.json"),
        `${JSON.stringify({ file: join(caseDir, "stopped.yaml"), port: await freePort() }, null, 2)}\n`,
      );
      const oldVersion = join(install, "versions", "0.2.0");
      const failRestart = join(caseDir, "fail-restart");
      await installFixture(install, "0.2.0");
      const prefix = await updateRunner(caseDir);
      const release = await releaseArchive("0.3.0", {
        restartLog,
        restartProbe: oldVersion,
        restartFailMarker: failRestart,
      });
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const requestUrl = new URL(request.url);
          if (requestUrl.pathname === "/install.sh")
            return new Response(await Bun.file(join(REPO_ROOT, "install.sh")).text());
          const match = /^\/download\/v([^/]+)\/([^/]+)$/.exec(requestUrl.pathname);
          if (match?.[1] === "0.3.0" && match[2] === ARCHIVE) return new Response(release.archive);
          if (match?.[1] === "0.3.0" && match[2] === "checksums.txt")
            return new Response(`${release.checksum}  ${ARCHIVE}\n`);
          return new Response("not found", { status: 404 });
        },
      });
      const base = `http://127.0.0.1:${server.port}`;
      const updateEnv = {
        ...env,
        BOARD_INSTALL: install,
        BOARD_INSTALLER: `${base}/install.sh`,
        BOARD_RELEASES: `${base}/download`,
        BOARD_RELEASES_API: `${base}/releases`,
        BOARD_NO_MODIFY_PATH: "1",
      };
      const token = (await readFile(join(workspace, "token"), "utf8")).trim();
      const baseUrl = url.replace(/\/mcp$/, "");

      const failed = await run([...prefix, "update", "0.4.0"], { cwd: REPO_ROOT, env: updateEnv, timeout: 30_000 });
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr).toContain("can't download board 0.4.0: is it a release?");
      expect(await Bun.file(restartLog).exists()).toBe(false);
      expect(await readdir(join(install, "versions"))).toEqual(["0.2.0"]);
      expect((await health(baseUrl, token)).pid).toBe(pid);

      await writeFile(failRestart, "fail\n");
      const failedRestart = await run([...prefix, "update", "0.3.0"], {
        cwd: REPO_ROOT,
        env: updateEnv,
        timeout: 30_000,
      });
      expect(failedRestart.exitCode).toBe(1);
      expect(failedRestart.stderr).toContain("fixture restart failed");
      // The old runtime stayed for the restart, and remains present after the failed restart.
      expect(await readFile(restartLog, "utf8")).toBe(`restart ${name}\nold-present\n`);
      expect((await readdir(join(install, "versions"))).sort()).toEqual(["0.2.0", "0.3.0"]);
      expect((await run([join(install, "bin", "board"), "version"], { cwd: REPO_ROOT, env })).stdout.trim()).toBe(
        "0.3.0",
      );
      expect((await health(baseUrl, token)).pid).toBe(pid);

      await rm(failRestart, { force: true });
      const upgraded = await run([...prefix, "update", "0.3.0"], { cwd: REPO_ROOT, env: updateEnv, timeout: 30_000 });
      expect(upgraded.exitCode).toBe(0);
      expect(await readFile(restartLog, "utf8")).toBe(`restart ${name}\nold-present\nrestart ${name}\nold-present\n`);
      expect(await readdir(join(install, "versions"))).toEqual(["0.3.0"]);
      expect((await run([join(install, "bin", "board"), "version"], { cwd: REPO_ROOT, env })).stdout.trim()).toBe(
        "0.3.0",
      );
      expect((await health(baseUrl, token)).pid).toBe(pid);
      expect(await Bun.file(join(stoppedWorkspace, "pid")).exists()).toBe(false);
      const status = await run([process.execPath, MAIN, "status", stopped], { cwd: REPO_ROOT, env });
      expect(status.stdout).toContain("stopped");

      expect((await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env })).exitCode).toBe(0);
      await waitForExit(pid);
      pid = undefined;
    } finally {
      if (server) await server.stop(true);
      if (pid !== undefined) await killIfAlive(pid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("removing a participant's MCP grant stops offering its tools to an existing session on the next request", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-lifecycle-permissions-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home);
    const name = "lifecycle-permissions";
    const workspace = join(boardHome, "workspaces", name);
    const { preload, modelLog, vmRoot, fakeProvider, fauxPath } = preloadFiles(caseDir);
    let docs: ReturnType<typeof Bun.serve> | undefined;
    let search: ReturnType<typeof Bun.serve> | undefined;
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let childOutput: (() => Promise<{ stdout: string; stderr: string }>) | undefined;
    let token = "";
    let base = "";
    try {
      await writeFile(
        fakeProvider,
        `import { appendFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from ${JSON.stringify(fauxPath)};
const log = process.env.BOARD_FAKE_MODEL_LOG;
const fake = fauxProvider({ provider: "test-model", models: [{ id: "fake-1", reasoning: false }] });
const text = (content) =>
  typeof content === "string"
    ? content
    : content.map((part) => (part.type === "text" ? part.text : "")).join("");
const reply = (context, _options, state) => {
  const users = context.messages
    .filter((message) => message.role === "user")
    .map((message) => text(message.content));
  const tools = context.messages
    .filter((message) => message.role === "toolResult")
    .map((message) => message.toolName);
  const worker = context.messages.some(
    (message) => message.role === "system" && message.sections != null && "worker" in message.sections,
  );
  if (log) {
    appendFileSync(
      log,
      JSON.stringify({
        call: state.callCount,
        kind: worker ? "worker" : "manager",
        users,
        messages: context.messages,
      }) + "\\n",
    );
  }
  if (worker) {
    if (users.some((value) => value.includes("Check the tools again."))) return fauxAssistantMessage("Worker answer 2.");
    return fauxAssistantMessage("Worker answer 1.");
  }
  if (users.some((value) => value.includes("Check the added grant."))) return fauxAssistantMessage("Manager answer 3.");
  if (users.some((value) => value.includes("Check again."))) {
    if (!tools.includes("worker_send")) {
      return fauxAssistantMessage(
        [fauxToolCall("worker_send", { id: "1-analyst", message: "Check the tools again." })],
        { stopReason: "toolUse" },
      );
    }
    if (users.some((value) => value.includes("Worker answer 2."))) return fauxAssistantMessage("Manager answer 2.");
    return fauxAssistantMessage("Waiting for the second analyst report.");
  }
  if (users.some((value) => value.includes("Check the docs grant."))) {
    if (!tools.includes("worker_create")) {
      return fauxAssistantMessage(
        [fauxToolCall("worker_create", { worker: "analyst", brief: "Run the first check." })],
        { stopReason: "toolUse" },
      );
    }
    if (users.some((value) => value.includes("Worker answer 1."))) return fauxAssistantMessage("Manager answer 1.");
    return fauxAssistantMessage("Waiting for the first analyst report.");
  }
  return fauxAssistantMessage("Unexpected conversation.");
};
fake.setResponses(Array.from({ length: 200 }, () => reply));
export function addFakeProvider<T extends { setProvider(provider: unknown): T }>(models: T): T {
  models.setProvider(fake.provider);
  return models;
}
`,
      );
      await writeFile(
        preload,
        `import { mock } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const fakeModulePath = ${JSON.stringify(fakeProvider)};
Bun.plugin({
  name: "board-fake-model",
  setup(build) {
    build.onLoad({ filter: /pi-ai\\/dist\\/providers\\/all\\.js$/ }, (args) => {
      const source = readFileSync(args.path, "utf8");
      const marker = "export function builtinModels(options) {";
      if (!source.includes(marker)) throw new Error("builtinModels marker not found");
      const contents = [
        "import { addFakeProvider as __boardAddFakeProvider } from " + JSON.stringify(fakeModulePath) + ";",
        source.replace(marker, "function __boardRealBuiltinModels(options) {"),
        "export function builtinModels(options) { return __boardAddFakeProvider(__boardRealBuiltinModels(options)); }",
      ].join("\\n");
      return { contents, loader: "js" };
    });
  },
});

function createFakeVm() {
  let current;
  let starts = 0;
  const vmRoot = process.env.BOARD_FAKE_VM_ROOT;
  if (!vmRoot) throw new Error("BOARD_FAKE_VM_ROOT is missing.");
  return {
    async start(_name, _template, clone) {
      starts += 1;
      const root = join(vmRoot, starts + "-room");
      mkdirSync(root, { recursive: true });
      current = { clone, root, paths: new Map() };
    },
    async stop() {
      current = undefined;
    },
    async remove() {
      current = undefined;
    },
    async run(_name, script) {
      if (!current) throw new Error("The room's sandbox isn't running.");
      const machine = current;
      let command = script;
      const entries = [...machine.paths.entries()].sort((a, b) => b[0].length - a[0].length);
      for (const [vmPath, hostPath] of entries) command = command.replaceAll(vmPath, JSON.stringify(hostPath));
      command = command.replaceAll("/work", JSON.stringify(machine.clone));
      const result = Bun.spawnSync(["bash", "-c", command], {
        cwd: machine.clone,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: machine.root,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        timeout: 5000,
        killSignal: "SIGKILL",
        stdout: "pipe",
        stderr: "pipe",
      });
      const stdout = new TextDecoder().decode(result.stdout).trim();
      const stderr = new TextDecoder().decode(result.stderr).trim();
      if (result.exitCode !== 0) throw new Error(stderr || "sandbox command failed (" + result.exitCode + ")");
      return stdout;
    },
    async upload(_name, hostFile, vmFile) {
      if (!current) throw new Error("The room's sandbox isn't running.");
      const target = join(current.root, vmFile.replaceAll("/", "_"));
      copyFileSync(hostFile, target);
      current.paths.set(vmFile, target);
    },
    async download() {
      throw new Error("Unexpected fake VM download.");
    },
    async command() {
      throw new Error("Unexpected fake VM command.");
    },
  };
}

await mock.module(${JSON.stringify(join(REPO_ROOT, "src/board/sandbox/microsandbox.ts"))}, () => ({
  createMicrosandbox: createFakeVm,
}));
`,
      );

      const docsHandler = createMcpHandler(() => {
        const server = new McpServer({ name: "docs", version: "1" });
        server.registerTool(
          "lookup",
          { description: "Look up documentation.", inputSchema: z.object({ query: z.string() }) },
          async ({ query }) => ({ content: [{ type: "text", text: `docs:${query}` }] }),
        );
        return server;
      });
      docs = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => docsHandler.fetch(request) });
      const docsUrl = `http://127.0.0.1:${docs.port}/mcp`;
      const searchHandler = createMcpHandler(() => {
        const server = new McpServer({ name: "search", version: "1" });
        server.registerTool(
          "query",
          { description: "Search for a term.", inputSchema: z.object({ query: z.string() }) },
          async ({ query }) => ({ content: [{ type: "text", text: `search:${query}` }] }),
        );
        return server;
      });
      search = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => searchHandler.fetch(request) });
      const searchUrl = `http://127.0.0.1:${search.port}/mcp`;
      const repo = await makeRepo(caseDir, env);
      const configPath = join(caseDir, "board.yaml");
      const writeConfig = (managerMcp: string[], workerMcp: string[]) =>
        writeFile(
          configPath,
          `name: ${name}
cwd: ${JSON.stringify(repo)}
manager:
  model: test-model/fake-1
  thinking: off
  mcp: ${JSON.stringify(managerMcp)}
workers:
  analyst:
    model: test-model/fake-1
    thinking: off
    role: Check the configured tools.
    mcp: ${JSON.stringify(workerMcp)}
mcp:
  docs:
    url: ${JSON.stringify(docsUrl)}
  search:
    url: ${JSON.stringify(searchUrl)}
sandbox:
  image: node:24
`,
        );
      await writeConfig(["docs", "search"], ["docs", "search"]);

      const port = await reserveBoardPort(boardHome, name, configPath);
      base = `http://127.0.0.1:${port}`;
      const spawned = await spawnServer(
        configPath,
        port,
        { ...env, BOARD_FAKE_MODEL_LOG: modelLog, BOARD_FAKE_VM_ROOT: vmRoot },
        preload,
      );
      child = spawned.process;
      childOutput = spawned.output;
      const ready = await waitUntilReady(base, join(workspace, "token"), child, childOutput);
      token = ready.token;
      expect(ready.health.ready).toBe(true);
      const pid = ready.health.pid;

      const created = await mcpCall(`${base}/mcp`, "room_create", { message: "Check the docs grant." });
      expect(created.isError).toBe(false);
      expect(created.text).toContain("Opened room #1.");
      const firstAnswer = await waitFor(async () => {
        const read = await mcpCall(`${base}/mcp`, "room_read", { room: 1 });
        return read.text.includes("Manager answer 1.") && read.text.includes("(open, idle)") ? read : undefined;
      }, "first manager answer");
      expect(firstAnswer.text).toContain("Manager answer 1.");

      const beforeRequests = await readModelRequests(modelLog);
      const managerBefore = beforeRequests.find((request) => request.kind === "manager");
      const workerBefore = beforeRequests.find((request) => request.kind === "worker");
      if (!managerBefore || !workerBefore) throw new Error("The first manager and worker requests weren't recorded.");
      expect(offeredTools(managerBefore)).toContain("mcp__docs__lookup");
      expect(offeredTools(managerBefore)).toContain("mcp__search__query");
      expect(offeredTools(workerBefore)).toContain("mcp__docs__lookup");
      expect(offeredTools(workerBefore)).toContain("mcp__search__query");

      await writeConfig(["search"], ["search"]);
      const reload = await run([process.execPath, MAIN, "reload", name], { cwd: REPO_ROOT, env });
      expect(reload.exitCode).toBe(0);
      expect(reload.stdout).toContain(`${name} reloaded.`);
      const afterReload = await health(base, token);
      expect(afterReload.ready).toBe(true);
      expect(afterReload.pid).toBe(pid);

      const sent = await mcpCall(`${base}/mcp`, "room_send", { room: 1, message: "Check again." });
      expect(sent.isError).toBe(false);
      const secondAnswer = await waitFor(async () => {
        const read = await mcpCall(`${base}/mcp`, "room_read", { room: 1 });
        return read.text.includes("Manager answer 2.") && read.text.includes("(open, idle)") ? read : undefined;
      }, "second manager answer");
      expect(secondAnswer.text).toContain("Manager answer 2.");

      const afterRequests = (await readModelRequests(modelLog)).slice(beforeRequests.length);
      const managerAfter = afterRequests.find(
        (request) => request.kind === "manager" && request.users.some((value) => value.includes("Check again.")),
      );
      const workerAfter = afterRequests.find(
        (request) =>
          request.kind === "worker" && request.users.some((value) => value.includes("Check the tools again.")),
      );
      if (!managerAfter || !workerAfter)
        throw new Error("The manager's and worker's requests after reload weren't recorded.");
      expect(offeredTools(managerAfter)).not.toContain("mcp__docs__lookup");
      expect(offeredTools(managerAfter)).toContain("mcp__search__query");
      expect(offeredTools(workerAfter)).not.toContain("mcp__docs__lookup");
      expect(offeredTools(workerAfter)).toContain("mcp__search__query");

      const afterChat = await health(base, token);
      expect(afterChat.ready).toBe(true);
      expect(afterChat.pid).toBe(pid);
      const managerHistory = await mcpCall(`${base}/mcp`, "room_read", { room: 1, limit: 50 });
      expect(managerHistory.text).toContain("Check the docs grant.");
      expect(managerHistory.text).toContain("Manager answer 1.");
      expect(managerHistory.text).toContain("Manager answer 2.");
      const workerHistory = await mcpCall(`${base}/mcp`, "room_read", { room: 1, worker: "1-analyst", limit: 50 });
      expect(workerHistory.text).toContain("Run the first check.");
      expect(workerHistory.text).toContain("Worker answer 1.");
      expect(workerHistory.text).toContain("Check the tools again.");
      expect(workerHistory.text).toContain("Worker answer 2.");

      await writeConfig(["docs", "search"], ["search"]);
      const reAdded = await run([process.execPath, MAIN, "reload", name], { cwd: REPO_ROOT, env });
      expect(reAdded.exitCode).toBe(0);
      const sentAgain = await mcpCall(`${base}/mcp`, "room_send", { room: 1, message: "Check the added grant." });
      expect(sentAgain.isError).toBe(false);
      const thirdAnswer = await waitFor(async () => {
        const read = await mcpCall(`${base}/mcp`, "room_read", { room: 1 });
        return read.text.includes("Manager answer 3.") && read.text.includes("(open, idle)") ? read : undefined;
      }, "third manager answer");
      expect(thirdAnswer.text).toContain("Manager answer 3.");
      const allRequests = await readModelRequests(modelLog);
      const reAddedRequest = allRequests.find(
        (request) =>
          request.kind === "manager" && request.users.some((value) => value.includes("Check the added grant.")),
      );
      if (!reAddedRequest) throw new Error("The manager's request after re-adding the docs grant wasn't recorded.");
      expect(offeredTools(reAddedRequest)).toContain("mcp__docs__lookup");
      expect(offeredTools(reAddedRequest)).toContain("mcp__search__query");
    } finally {
      if (base && token) {
        await fetch(`${base}/board/stop`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(2000),
        }).catch(() => {});
      }
      if (child) {
        const running = child;
        if (base && token) {
          await waitFor(() => (running.exitCode !== null ? true : undefined), "Board process stopping", 5000).catch(
            () => {},
          );
        }
        if (running.exitCode === null) running.kill("SIGKILL");
        await running.exited.catch(() => {});
      }
      if (childOutput) await childOutput().catch(() => {});
      await docs?.stop(true);
      await search?.stop(true);
      const pidPath = join(workspace, "pid");
      const lastPid = Number(
        await readFile(pidPath, "utf8")
          .then((text) => text.trim())
          .catch(() => ""),
      );
      if (Number.isInteger(lastPid) && lastPid > 0) await killIfAlive(lastPid);
      await rm(caseDir, { recursive: true, force: true });
    }
  });
});

type ModelRequest = {
  call: number;
  kind: "manager" | "worker";
  users: string[];
  messages: { role?: string; toolsAdded?: { name?: string }[]; toolsRemoved?: { name?: string }[] }[];
};

async function readModelRequests(path: string): Promise<ModelRequest[]> {
  const text = await Bun.file(path)
    .text()
    .catch(() => "");
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ModelRequest);
}

function offeredTools(request: ModelRequest): string[] {
  const tools = new Set<string>();
  for (const message of request.messages) {
    if (message.role !== "system") continue;
    for (const tool of message.toolsAdded ?? []) if (tool.name) tools.add(tool.name);
    for (const tool of message.toolsRemoved ?? []) if (tool.name) tools.delete(tool.name);
  }
  return [...tools];
}
