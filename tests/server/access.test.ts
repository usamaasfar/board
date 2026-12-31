import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { lockBoard } from "../../src/server/lock.ts";
import { ObservationStreams } from "../../src/server/streams.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const MAIN = join(REPO_ROOT, "src/main.ts");
const HTTP_TIMEOUT = 5000;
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

function environment(boardHome: string, home: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "",
    HOME: home,
    BOARD_HOME: boardHome,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    OPENAI_API_KEY: "test-key-not-real",
  };
}

function git(repo: string, env: Record<string, string>, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repo,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  const stderr = new TextDecoder().decode(result.stderr).trim();
  if (result.exitCode !== 0) throw new Error(stderr || `git ${args.join(" ")} failed (${result.exitCode})`);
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

async function waitFor<T>(
  check: () => T | undefined | Promise<T | undefined>,
  description: string,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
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

async function stopBoard(name: string, pid: number | undefined, env: Record<string, string>): Promise<void> {
  await run([process.execPath, MAIN, "stop", name], { cwd: REPO_ROOT, env, timeout: 10_000 }).catch(() => {});
  if (pid === undefined) return;
  await waitFor(async () => ((await processAlive(pid)) ? undefined : true), `process ${pid} to exit`, 5000).catch(
    () => {},
  );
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

type BoardHandle = {
  name: string;
  base: string;
  url: string;
  port: number;
  pid: number;
  token: string;
  workspace: string;
};

async function createFixture() {
  const caseDir = await mkdtemp(join(tmpdir(), "board-access-test-"));
  const home = join(caseDir, "home");
  const boardHome = join(caseDir, "board-home");
  await mkdir(home, { recursive: true });
  const env = environment(boardHome, home);
  const started: { name: string; pid?: number }[] = [];
  let disposed = false;

  async function startBoard(name: string): Promise<BoardHandle> {
    const dir = join(caseDir, name);
    await mkdir(dir, { recursive: true });
    const repo = await makeRepo(dir, env);
    const config = join(dir, "board.yaml");
    await writeFile(
      config,
      `name: ${name}
cwd: ${JSON.stringify(repo)}
manager:
  model: openai/gpt-4.1
  thinking: off
workers: {}
`,
    );
    const workspace = join(boardHome, "workspaces", name);
    const port = await freePort();
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    await writeFile(join(workspace, "board.json"), `${JSON.stringify({ file: config, port }, null, 2)}\n`);
    const entry: { name: string; pid?: number } = { name };
    started.push(entry);
    const result = await run([process.execPath, MAIN, "start", config], {
      cwd: REPO_ROOT,
      env,
      timeout: 20_000,
    });
    const pidText = await readFile(join(workspace, "pid"), "utf8").catch(() => "");
    const pid = Number(pidText.trim());
    if (Number.isInteger(pid) && pid > 0) entry.pid = pid;
    if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout || "board start failed");
    const matched = result.stdout.match(/MCP: (http:\/\/127\.0\.0\.1:(\d+))(\/mcp)/);
    if (!matched) throw new Error(`board start didn't print an MCP URL: ${result.stdout}`);
    const base = matched[1] ?? "";
    const startedPort = Number(matched[2]);
    if (startedPort !== port) throw new Error(`Board started on ${startedPort}, expected registered port ${port}.`);
    const token = (await readFile(join(workspace, "token"), "utf8")).trim();
    return { name, base, url: `${base}/mcp`, port, pid, token, workspace };
  }

  return {
    env,
    startBoard,
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const board of [...started].reverse()) {
        await stopBoard(board.name, board.pid, env).catch(() => {});
      }
      await rm(caseDir, { recursive: true, force: true });
    },
  };
}

async function mcpCall(
  url: string,
  name: string,
  args: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(HTTP_TIMEOUT),
  });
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

function rawHttp(port: number, request: string, timeoutMs = HTTP_TIMEOUT): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolvePromise(Buffer.concat(chunks).toString("utf8"));
    };
    const socket = connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => {
      socket.destroy();
      finish(new Error(`Raw HTTP to port ${port} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    socket.on("connect", () => socket.write(request));
    socket.on("data", (chunk) => chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
    socket.on("end", () => finish());
    socket.on("close", () => finish());
    socket.on("error", (error) => finish(error));
  });
}

function statusCode(raw: string): number {
  const first = raw.split("\r\n", 1)[0] ?? "";
  const matched = first.match(/^HTTP\/\d\.\d (\d{3})/);
  if (!matched) throw new Error(`Unexpected HTTP response: ${raw.slice(0, 200)}`);
  return Number(matched[1]);
}

function rawMcpRequest(options: { host: string; origin?: string }): string {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "view", arguments: {} },
  });
  const headers = [
    `POST /mcp HTTP/1.1`,
    `Host: ${options.host}`,
    ...(options.origin === undefined ? [] : [`Origin: ${options.origin}`]),
    `Content-Type: application/json`,
    `Accept: application/json, text/event-stream`,
    `Content-Length: ${Buffer.byteLength(body)}`,
    `Connection: close`,
  ];
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

describe("server access", () => {
  setDefaultTimeout(30_000);

  test("two Boards' MCP URLs are isolated", async () => {
    const fixture = await createFixture();
    try {
      const first = await fixture.startBoard("access-one");
      const second = await fixture.startBoard("access-two");
      expect(first.url).not.toBe(second.url);

      const wrote = await mcpCall(first.url, "page_write", { path: "notes/first", content: "Only in the first." });
      expect(wrote.isError).toBe(false);
      const created = await mcpCall(second.url, "task_create", {
        title: "Second Board task",
        description: "Belongs to the second Board only.",
      });
      expect(created.isError).toBe(false);

      const firstView = await mcpCall(first.url, "view");
      expect(firstView.isError).toBe(false);
      expect(firstView.text).toContain("notes/first");
      expect(firstView.text).not.toContain("Second Board task");
      expect((await mcpCall(first.url, "task_list")).text).toBe("No tasks.");
      expect((await mcpCall(first.url, "page_list")).text).toContain("notes/first");

      const secondView = await mcpCall(second.url, "view");
      expect(secondView.isError).toBe(false);
      expect(secondView.text).toContain("Second Board task");
      expect(secondView.text).not.toContain("notes/first");
      expect((await mcpCall(second.url, "task_list")).text).toContain("Second Board task");
      expect((await mcpCall(second.url, "page_list")).text).toBe("No pages.");
    } finally {
      await fixture.dispose();
    }
  });

  test("private streams reject missing and wrong tokens", async () => {
    const fixture = await createFixture();
    try {
      const board = await fixture.startBoard("access-streams");
      const paths = ["/board", "/board/overview", "/board/detail?kind=page&path=notes/first"];
      for (const path of paths) {
        const missing = await fetch(`${board.base}${path}`, {
          signal: AbortSignal.timeout(HTTP_TIMEOUT),
        });
        expect(missing.status).toBe(401);
        await missing.text();

        const wrong = await fetch(`${board.base}${path}`, {
          headers: { authorization: "Bearer not-this-board's-token" },
          signal: AbortSignal.timeout(HTTP_TIMEOUT),
        });
        expect(wrong.status).toBe(401);
        await wrong.text();
      }
      for (const path of ["/board/reload", "/board/stop"]) {
        const attempts: Record<string, string>[] = [{}, { authorization: "Bearer not-this-board's-token" }];
        for (const headers of attempts) {
          const response = await fetch(`${board.base}${path}`, {
            method: "POST",
            headers,
            signal: AbortSignal.timeout(HTTP_TIMEOUT),
          });
          expect(response.status).toBe(401);
          await response.text();
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT);
      try {
        const overview = await fetch(`${board.base}/board/overview`, {
          headers: { authorization: `Bearer ${board.token}` },
          signal: controller.signal,
        });
        expect(overview.status).toBe(200);
        const reader = overview.body?.getReader();
        expect(reader).toBeDefined();
        if (!reader) throw new Error("Overview stream has no body.");
        const first = await reader.read();
        const line = new TextDecoder().decode(first.value).trim();
        const view = JSON.parse(line) as { rooms: unknown[]; statuses: unknown[] };
        expect(view.rooms).toEqual([]);
        expect(view.statuses.length).toBeGreaterThan(0);
        await reader.cancel().catch(() => {});
        controller.abort();
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await fixture.dispose();
    }
  });

  test("MCP rejects disallowed Host and Origin and accepts the intended local client", async () => {
    const fixture = await createFixture();
    try {
      const board = await fixture.startBoard("access-mcp");
      const rejectedHost = await rawHttp(board.port, rawMcpRequest({ host: "board.example", origin: board.base }));
      expect(statusCode(rejectedHost)).toBe(403);
      expect(rejectedHost).toContain("Invalid Host");

      const rejectedBoardHost = await rawHttp(
        board.port,
        "GET /board HTTP/1.1\r\nHost: board.example\r\nConnection: close\r\n\r\n",
      );
      expect(statusCode(rejectedBoardHost)).toBe(403);
      expect(rejectedBoardHost).toContain("Invalid Host");

      const rejectedOrigin = await rawHttp(
        board.port,
        rawMcpRequest({ host: `127.0.0.1:${board.port}`, origin: "https://evil.example" }),
      );
      expect(statusCode(rejectedOrigin)).toBe(403);
      expect(rejectedOrigin).toContain("Invalid Origin");

      const local = await mcpCall(board.url, "view", {}, { origin: board.base });
      expect(local.isError).toBe(false);
      expect(local.text).toContain("Rooms");
      expect(local.text).toContain("No rooms.");
    } finally {
      await fixture.dispose();
    }
  });

  test("a failed close still removes token and pid and releases the lock", async () => {
    const caseDir = await mkdtemp(join(tmpdir(), "board-access-closefail-"));
    const home = join(caseDir, "home");
    const boardHome = join(caseDir, "board-home");
    await mkdir(home, { recursive: true });
    const env = environment(boardHome, home);
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      const repo = await makeRepo(caseDir, env);
      const config = join(caseDir, "board.yaml");
      const name = "close-fail";
      await writeFile(
        config,
        `name: ${name}\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: openai/gpt-4.1\n  thinking: off\nworkers: {}\n`,
      );
      const preload = join(caseDir, "preload.ts");
      await writeFile(
        preload,
        `import { mock } from "bun:test";
mock.module(${JSON.stringify(join(REPO_ROOT, "src/board/board.ts"))}, () => ({
  openBoard: async () => ({
    author: { name: "Test Developer", email: "dev@example.test", fromGit: true },
    modelSettings: () => ({ manager: { name: "manager", model: "openai/gpt-4.1", thinking: "off" }, workers: [] }),
    warnings: () => [],
    close: async () => { throw new Error("close failed deliberately"); },
  }),
}));
`,
      );
      const port = await freePort();
      const base = `http://127.0.0.1:${port}`;
      const workspace = join(boardHome, "workspaces", name);
      const running = Bun.spawn(
        [process.execPath, "--preload", preload, MAIN, "serve", config, "--port", String(port)],
        {
          cwd: REPO_ROOT,
          env,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      child = running;
      const token = await waitFor(async () => {
        const value = await readFile(join(workspace, "token"), "utf8")
          .then((text) => text.trim())
          .catch(() => "");
        if (!value) return undefined;
        const response = await fetch(`${base}/board`, {
          headers: { authorization: `Bearer ${value}` },
          signal: AbortSignal.timeout(HTTP_TIMEOUT),
        }).catch(() => undefined);
        if (!response?.ok) return undefined;
        const health = (await response.json()) as { ready?: boolean };
        return health.ready ? value : undefined;
      }, "Board health ready");
      const stopping = await fetch(`${base}/board/stop`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(HTTP_TIMEOUT),
      });
      expect(stopping.ok).toBe(true);
      await stopping.text();
      expect(await running.exited).toBe(1);
      const stderr = await new Response(running.stderr).text();
      expect(stderr).toContain("close failed deliberately");
      expect(await Bun.file(join(workspace, "token")).exists()).toBe(false);
      expect(await Bun.file(join(workspace, "pid")).exists()).toBe(false);
      const lock = lockBoard(join(workspace, "lock"), false);
      expect(lock).toBeDefined();
      lock?.close();
    } finally {
      if (child && child.exitCode === null) child.kill("SIGKILL");
      if (child) await child.exited.catch(() => {});
      await rm(caseDir, { recursive: true, force: true });
    }
  });

  test("stream shutdown waits for iterator cleanup, including a concurrent disconnect", async () => {
    for (const disconnect of [false, true]) {
      const streams = new ObservationStreams();
      const cleaning = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let finished = false;
      const response = streams.ndjson(async function* (signal) {
        try {
          yield 1;
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => resolve(), { once: true });
          });
        } finally {
          cleaning.resolve();
          await release.promise;
          finished = true;
        }
      });
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Observation response has no body.");
      expect((await reader.read()).done).toBe(false);
      const pending = disconnect ? reader.cancel() : reader.read();
      const closing = streams.close();
      await cleaning.promise;
      expect(finished).toBe(false);
      let closed = false;
      void closing.then(() => (closed = true));
      await Bun.sleep(0);
      expect(closed).toBe(false);
      release.resolve();
      await Promise.all([closing, pending]);
      expect(finished).toBe(true);
      if (!disconnect) expect((await reader.read()).done).toBe(true);
    }
  });
});
