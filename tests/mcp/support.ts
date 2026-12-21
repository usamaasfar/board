import { spyOn } from "bun:test";
import { realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createModels, type FauxResponseFactory, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { packagedDaemon } from "@earendil-works/pi-env";
import { type Board, openBoard } from "../../src/board/board.ts";
import * as microsandboxModule from "../../src/board/sandbox/microsandbox.ts";
import type { Vm } from "../../src/board/sandbox/vm.ts";
import { loadConfig } from "../../src/config/load.ts";
import type { BoardPaths } from "../../src/config/paths.ts";
import { Auth } from "../../src/integrations/auth.ts";
import * as modelsModule from "../../src/integrations/models.ts";
import { mcpHandler } from "../../src/mcp/server.ts";

export const ANSWER = "Work complete.";
const MCP_TIMEOUT = 5000;
const SHELL_TIMEOUT = 5000;
type Gate = ReturnType<typeof newGate>;
type FauxArgs = Parameters<FauxResponseFactory>;

export type FakeModelReply = (context: FauxArgs[0], options: FauxArgs[1]) => ReturnType<FauxResponseFactory>;

/** Runs the real pi-env daemon on the host scratch clone, translating `/work` paths across the fake VM boundary. */
const DAEMON_PROXY = String.raw`
import { spawn } from "node:child_process";
const daemon = process.argv[1];
const clone = process.argv[2];
const args = process.argv.slice(3);
const toHost = (value) => {
  if (typeof value === "string")
    return value.replace(/(^|[^A-Za-z0-9_.-])\/work(?=$|\/)/g, (_, prefix) => prefix + clone);
  if (Array.isArray(value)) return value.map(toHost);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toHost(item)]));
  return value;
};
const toWork = (value) => {
  if (typeof value === "string") return value.split(clone).join("/work");
  if (Array.isArray(value)) return value.map(toWork);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toWork(item)]));
  return value;
};
const encode = (type, id, json, payload) => {
  const body = Buffer.from(JSON.stringify(json), "utf8");
  const header = Buffer.alloc(13);
  header.writeUInt32BE(9 + body.length + payload.length, 0);
  header.writeUInt8(type, 4);
  header.writeUInt32BE(id, 5);
  header.writeUInt32BE(body.length, 9);
  return Buffer.concat([header, body, payload]);
};
const split = (buffer, onFrame) => {
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const length = buffer.readUInt32BE(offset);
    if (buffer.length - offset < 4 + length) break;
    const body = buffer.subarray(offset + 4, offset + 4 + length);
    const jsonLength = body.readUInt32BE(5);
    onFrame(
      body.readUInt8(0),
      body.readUInt32BE(1),
      JSON.parse(body.subarray(9, 9 + jsonLength).toString("utf8")),
      body.subarray(9 + jsonLength),
    );
    offset += 4 + length;
  }
  return buffer.subarray(offset);
};
const child = spawn(daemon, args, { cwd: clone, stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (chunk) => process.stderr.write(chunk));
let input = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  input = split(Buffer.concat([input, chunk]), (type, id, json, payload) => {
    child.stdin.write(encode(type, id, type === 1 ? toHost(json) : json, payload));
  });
});
process.stdin.on("end", () => child.stdin.end());
let output = Buffer.alloc(0);
let synced = false;
child.stdout.on("data", (chunk) => {
  output = Buffer.concat([output, chunk]);
  if (!synced) {
    const newline = output.indexOf(0x0a);
    if (newline < 0) return;
    process.stdout.write(output.subarray(0, newline + 1));
    output = output.subarray(newline + 1);
    synced = true;
  }
  output = split(output, (type, id, json, payload) => {
    process.stdout.write(encode(type, id, toWork(json), payload));
  });
});
child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", () => process.exit(1));
process.on("SIGTERM", () => {
  child.kill();
  process.exit(0);
});
`;

const newGate = () => {
  const value = Promise.withResolvers<void>();
  void value.promise.catch(() => {});
  return value;
};

async function bounded<T>(promise: Promise<T>, description: string, state: () => string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${description}. Last state: ${state()}`)),
      MCP_TIMEOUT,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function createFakeModel(reply?: FakeModelReply) {
  const requests: string[][] = [];
  const faux = fauxProvider({ provider: "test-model", models: [{ id: "fake-1", reasoning: false }] });
  const answer = reply ?? (() => fauxAssistantMessage(ANSWER));
  const respond: FauxResponseFactory = async (context, options) => {
    const users = context.messages.filter((message) => message.role === "user");
    requests.push(
      users.map((m) =>
        typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(""),
      ),
    );
    return answer(context, options);
  };
  // Plain rooms and sandboxes get the prior three responses; scripted workers use a fixed modest budget.
  faux.setResponses(Array.from({ length: reply === undefined ? 3 : 8 }, () => respond));
  return {
    provider: faux.provider,
    requests,
    get calls() {
      return faux.state.callCount;
    },
  };
}

/** A value as one shell word. */
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function shell(cwd: string, command: string, home: string): string {
  const child = Bun.spawnSync(["bash", "-c", command], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    timeout: SHELL_TIMEOUT,
    killSignal: "SIGKILL",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new TextDecoder().decode(child.stderr).trim();
  if (child.exitCode !== 0) {
    throw new Error(stderr || `shell command failed (bound ${SHELL_TIMEOUT}ms, exit ${child.exitCode}).`);
  }
  return new TextDecoder().decode(child.stdout).trim();
}

function createFakeVm(stageRoot: string) {
  type FakeMachine = { name: string; clone: string; root: string; paths: Map<string, string> };
  const machines = new Map<string, FakeMachine>();
  let current: FakeMachine | undefined;
  const counts = { starts: 0, stops: 0 };
  const handlers: {
    onStart?: (call: number) => void | Promise<void>;
    onRun?: () => void | Promise<void>;
    onStop?: () => void | Promise<void>;
  } = {};
  const machine = () => {
    if (!current) throw new Error("The room's sandbox isn't running.");
    return current;
  };
  const hostPath = (m: FakeMachine, vmPath: string) => {
    const known = m.paths.get(vmPath);
    if (known !== undefined) return known;
    if (vmPath === m.root || vmPath.startsWith(`${m.root}/`)) return vmPath;
    if (vmPath === "/work") return m.clone;
    if (vmPath.startsWith("/work/")) return join(m.clone, vmPath.slice("/work/".length));
    if (vmPath === "/var/lib/board") return join(m.root, "board");
    if (vmPath.startsWith("/var/lib/board/")) return join(m.root, "board", vmPath.slice("/var/lib/board/".length));
    if (vmPath.startsWith("/tmp/")) return join(m.root, "tmp", vmPath.slice("/tmp/".length));
    return join(m.root, vmPath.replace(/^\/+/, ""));
  };
  /**
   * The host's native daemon, copied to scratch: the fake VM runs on the host, while the real Board uploads the Linux
   * guest daemon for its VM.
   */
  const hostDaemon = async (m: { root: string }) => {
    const target = join(m.root, "bin", "pi-env");
    const source = packagedDaemon({
      platform: process.platform === "darwin" ? "darwin" : "linux",
      arch: process.arch === "arm64" ? "arm64" : "x64",
    });
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    await chmod(target, 0o755);
    return target;
  };
  const vm: Vm = {
    async start(name, _template, clone) {
      counts.starts++;
      await handlers.onStart?.(counts.starts);
      let known = machines.get(name);
      if (!known) {
        const base = join(stageRoot, name);
        await mkdir(join(base, "tmp"), { recursive: true });
        known = { name, clone, root: realpathSync(base), paths: new Map() };
        machines.set(name, known);
      } else {
        await mkdir(join(known.root, "tmp"), { recursive: true });
      }
      known.clone = realpathSync(clone);
      current = known;
    },
    async stop() {
      counts.stops++;
      await handlers.onStop?.();
      current = undefined;
    },
    async run(_name, script) {
      const m = machine();
      let command = script;
      const replacements = [...m.paths.entries()].sort(([a], [b]) => b.length - a.length);
      for (const [vmPath, host] of replacements) command = command.replaceAll(vmPath, quote(host));
      command = command.replaceAll("/tmp/push.bundle", quote(join(m.root, "tmp", "push.bundle")));
      command = command.replaceAll("/var/lib/board", quote(join(m.root, "board")));
      command = command.replaceAll("/work", quote(m.clone));
      const stdout = shell(m.clone, command, m.root);
      await handlers.onRun?.();
      return stdout.split(join(m.root, "board")).join("/var/lib/board").split(m.clone).join("/work");
    },
    async upload(_name, hostFile, vmFile) {
      const m = machine();
      const target = hostPath(m, vmFile);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(hostFile, target);
      m.paths.set(vmFile, target);
    },
    async download(_name, vmFile, hostFile) {
      const m = machine();
      const source = hostPath(m, vmFile);
      await mkdir(dirname(hostFile), { recursive: true });
      await copyFile(source, hostFile);
    },
    async command(_name, argv) {
      const m = machine();
      if (argv.length === 0) throw new Error("Unexpected fake VM command without a program.");
      return [process.execPath, "-e", DAEMON_PROXY, await hostDaemon(m), m.clone, ...argv.slice(1)];
    },
    async remove(name) {
      const known = machines.get(name);
      if (known) {
        await rm(known.root, { recursive: true, force: true });
        machines.delete(name);
      }
      if (current?.name === name) current = undefined;
    },
  };
  return {
    vm,
    counts,
    handlers,
    get clone() {
      return machine().clone;
    },
    get root() {
      return machine().root;
    },
  };
}

function callTool(handler: ReturnType<typeof mcpHandler>) {
  return async (name: string, args: Record<string, unknown> = {}) => {
    const request = new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const response = await bounded(handler.fetch(request), `MCP ${name} request`, () => "fetching");
    const raw = await bounded(response.text(), `MCP ${name} response`, () => "consuming SSE");
    const line = raw.split("\n").find((candidate) => candidate.startsWith("data:"));
    if (!line) throw new Error(`No MCP data line for ${name}: ${raw}`);
    const payload = JSON.parse(line.slice(5)) as {
      result?: { content?: { type?: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
      error?: { message?: string };
    };
    if (payload.error) throw new Error(payload.error.message ?? JSON.stringify(payload.error));
    return {
      content: payload.result?.content ?? [],
      text: (payload.result?.content ?? []).map((block) => block.text ?? "").join("\n"),
      isError: payload.result?.isError === true,
    };
  };
}

export async function untilMcp(board: Board, description: string, check: () => Promise<boolean>) {
  const abort = new AbortController();
  let lastView = "none";
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, MCP_TIMEOUT);
  try {
    for await (const view of board.watch(abort.signal)) {
      lastView = view.rooms.map((room) => `${room.id}:${room.sandbox}:${room.working}`).join(",") || "no rooms";
      if (await check()) return;
    }
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
  throw new Error(`${timedOut ? "Timed out" : "Board watch ended"} waiting for ${description}. Last view: ${lastView}`);
}

type OpenedBoard = Awaited<ReturnType<Awaited<ReturnType<typeof createFixture>>["open"]>>;

export async function waitForAnswer(opened: OpenedBoard) {
  await untilMcp(opened.board, "initial manager answer through room_read", async () =>
    (await opened.call("room_read", { room: 1 })).text.includes(ANSWER),
  );
}

const defaultConfig = (repo: string) =>
  `name: room-test\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: test-model/fake-1\n  thinking: off\nworkers: {}\nsandbox:\n  image: node:24\n`;

export type FixtureOptions = {
  /** Replaces the default board.yaml text built with the scratch repository path. */
  config?: (repo: string) => string;
  /** Scripts model responses; the default answers with `ANSWER`. */
  reply?: FakeModelReply;
};

export async function createFixture(options: FixtureOptions = {}) {
  const caseDir = await mkdtemp(join(tmpdir(), "board-mcp-test-"));
  let restoreSpies = () => {};
  try {
    const repo = join(caseDir, "repo");
    await mkdir(repo, { recursive: true });
    shell(
      repo,
      `git init -q -b main && git config user.name "Test Developer" && git config user.email dev@example.test && echo "# Fixture" > README.md && git add README.md && git commit -q -m Initial`,
      repo,
    );
    const configPath = join(caseDir, "board.yaml");
    await writeFile(configPath, (options.config ?? defaultConfig)(repo));
    const dir = join(caseDir, "board");
    const paths: BoardPaths = {
      dir,
      registration: join(dir, "board.json"),
      token: join(dir, "token"),
      lock: join(dir, "lock"),
      pid: join(dir, "pid"),
      log: join(dir, "board.log"),
      auth: join(dir, "auth.json"),
      data: join(dir, "board.sqlite"),
      durable: join(dir, "durable.sqlite"),
      clones: join(dir, "clones"),
    };
    const model = createFakeModel(options.reply);
    const vm = createFakeVm(join(caseDir, "vm"));
    const gates: Gate[] = [];
    const boards: { close: () => Promise<void> }[] = [];
    const makeGate = () => {
      const next = newGate();
      gates.push(next);
      return next;
    };
    const modelsSpy = spyOn(modelsModule, "loadModels").mockImplementation((auth, catalogs) => {
      const models = createModels({ credentials: auth?.models, modelsStore: catalogs });
      models.setProvider(model.provider);
      return models;
    });
    const vmSpy = spyOn(microsandboxModule, "createMicrosandbox").mockReturnValue(vm.vm);
    restoreSpies = () => {
      vmSpy.mockRestore();
      modelsSpy.mockRestore();
    };
    return {
      repo,
      model,
      vm,
      gate: makeGate,
      pauseStart(before?: (attempt: number) => void) {
        const entered = makeGate();
        const release = makeGate();
        vm.handlers.onStart = async (attempt) => {
          before?.(attempt);
          entered.resolve();
          await release.promise;
        };
        return { entered, release };
      },
      wait: <T>(promise: Promise<T>, description: string) =>
        bounded(
          promise,
          description,
          () => `calls=${model.calls}, starts=${vm.counts.starts}, stops=${vm.counts.stops}`,
        ),
      async open() {
        const config = await loadConfig(configPath);
        await mkdir(paths.dir, { recursive: true, mode: 0o700 });
        const board = await openBoard(config, paths, new Auth(paths.auth));
        let closing: Promise<void> | undefined;
        const handle = { board, call: callTool(mcpHandler(() => board)), close: () => (closing ??= board.close()) };
        boards.push(handle);
        return handle;
      },
      async [Symbol.asyncDispose]() {
        for (const pending of gates) pending.reject(new Error("test cleanup"));
        try {
          for (const board of [...boards].reverse()) await board.close();
        } finally {
          restoreSpies();
          await rm(caseDir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    restoreSpies();
    await rm(caseDir, { recursive: true, force: true });
    throw error;
  }
}
