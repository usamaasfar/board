import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, type FauxResponseFactory, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { type Board, openBoard } from "../../src/board/board.ts";
import * as microsandboxModule from "../../src/board/sandbox/microsandbox.ts";
import type { Vm } from "../../src/board/sandbox/vm.ts";
import { loadConfig } from "../../src/config/load.ts";
import type { BoardPaths } from "../../src/config/paths.ts";
import { Auth } from "../../src/integrations/auth.ts";
import * as modelsModule from "../../src/integrations/models.ts";
import { mcpHandler } from "../../src/mcp/server.ts";

const ANSWER = "Work complete.";
const MCP_TIMEOUT = 5000;
const SHELL_TIMEOUT = 5000;
type Gate = ReturnType<typeof newGate>;

const newGate = () => {
  const value = Promise.withResolvers<void>();
  void value.promise.catch(() => {});
  return value;
};

async function bounded<T>(promise: Promise<T>, description: string, state: () => string, timeoutMs = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${description}. Last state: ${state()}`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function createFakeModel() {
  const requests: string[][] = [];
  const faux = fauxProvider({ provider: "test-model", models: [{ id: "fake-1", reasoning: false }] });
  const respond: FauxResponseFactory = async (context) => {
    const users = context.messages.filter((message) => message.role === "user");
    requests.push(
      users.map((m) =>
        typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join(""),
      ),
    );
    return fauxAssistantMessage(ANSWER);
  };
  faux.setResponses(Array.from({ length: 3 }, () => respond));
  return {
    provider: faux.provider,
    requests,
    get calls() {
      return faux.state.callCount;
    },
  };
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function shell(cwd: string, command: string, home: string, timeout = SHELL_TIMEOUT): string {
  const child = Bun.spawnSync(["bash", "-c", command], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
    timeout,
    killSignal: "SIGKILL",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new TextDecoder().decode(child.stderr).trim();
  if (child.exitCode !== 0) {
    throw new Error(stderr || `shell command failed (bound ${timeout}ms, exit ${child.exitCode}).`);
  }
  return new TextDecoder().decode(child.stdout).trim();
}

function createFakeVm(stageRoot: string) {
  let current: { clone: string; root: string; paths: Map<string, string> } | undefined;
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
  const fail = () => Promise.reject(new Error("Unexpected fake VM operation."));
  const vm: Vm = {
    async start(_name, _template, clone) {
      counts.starts++;
      await handlers.onStart?.(counts.starts);
      const root = join(stageRoot, `${counts.starts}-room`);
      await mkdir(root, { recursive: true });
      current = { clone, root, paths: new Map() };
    },
    async stop() {
      counts.stops++;
      await handlers.onStop?.();
      current = undefined;
    },
    async run(_name, script) {
      const m = machine();
      let command = script;
      for (const [vmPath, hostPath] of m.paths) command = command.replaceAll(vmPath, quote(hostPath));
      command = command.replaceAll("/work", quote(m.clone));
      const stdout = shell(m.clone, command, m.root);
      await handlers.onRun?.();
      return stdout;
    },
    async upload(_name, hostFile, vmFile) {
      const m = machine();
      const target = join(m.root, vmFile.replaceAll("/", "_"));
      await copyFile(hostFile, target);
      m.paths.set(vmFile, target);
    },
    remove: fail,
    download: fail,
    command: fail,
  };
  return {
    vm,
    counts,
    handlers,
    get clone() {
      return machine().clone;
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
    const response = await bounded(handler.fetch(request), `MCP ${name} request`, () => "fetching", MCP_TIMEOUT);
    const raw = await bounded(response.text(), `MCP ${name} response`, () => "consuming SSE", MCP_TIMEOUT);
    const line = raw.split("\n").find((candidate) => candidate.startsWith("data:"));
    if (!line) throw new Error(`No MCP data line for ${name}: ${raw}`);
    const payload = JSON.parse(line.slice(5)) as {
      result?: { content?: { text?: string }[]; isError?: boolean };
      error?: { message?: string };
    };
    if (payload.error) throw new Error(payload.error.message ?? JSON.stringify(payload.error));
    return {
      text: (payload.result?.content ?? []).map((block) => block.text ?? "").join("\n"),
      isError: payload.result?.isError === true,
    };
  };
}

async function untilMcp(board: Board, description: string, check: () => Promise<boolean>, timeoutMs = 5000) {
  const abort = new AbortController();
  let lastView = "none";
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, timeoutMs);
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

async function createFixture() {
  const caseDir = await mkdtemp(join(tmpdir(), "board-rooms-test-"));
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
    await writeFile(
      configPath,
      `name: room-test\ncwd: ${JSON.stringify(repo)}\nmanager:\n  model: test-model/fake-1\n  thinking: off\nworkers: {}\nsandbox:\n  image: node:24\n`,
    );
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
    const model = createFakeModel();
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
      paths,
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

describe("rooms over MCP", () => {
  setDefaultTimeout(30_000);

  test("new manager work makes its first model request only after sandbox readiness", async () => {
    // Arrange
    await using fixture = await createFixture();
    const start = fixture.pauseStart();
    const board = await fixture.open();
    const message = "Investigate startup latency";

    // Act
    await board.call("room_create", { message });
    await fixture.wait(start.entered.promise, "sandbox start request");

    // Assert: the brief waits for the sandbox instead of being admitted to the manager.
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
    expect(fixture.model.calls).toBe(0);

    start.release.resolve();
    await untilMcp(board.board, "first model answer after sandbox readiness", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    expect(fixture.model.calls).toBe(1);
    expect(fixture.model.requests.flat().filter((text) => text.includes(message))).toHaveLength(1);
  });

  test("startup failure is visible through MCP, makes zero model requests, and a retry delivers the original first", async () => {
    // Arrange
    await using fixture = await createFixture();
    const failure = "image pull failed: registry timeout";
    const original = "Trace startup delay";
    const retry = "Try again after the registry is fixed";
    const retryStart = fixture.pauseStart((attempt) => {
      if (attempt === 1) throw new Error(failure);
    });
    const board = await fixture.open();

    // Act: create a room whose sandbox cannot start.
    await board.call("room_create", { message: original });

    // Assert: the failure is visible through MCP, no input was admitted and no model ran.
    await untilMcp(board.board, "sandbox failure visible through room_read", async () =>
      (await board.call("room_read", { room: 1 })).text.includes("sandbox failed"),
    );
    expect((await board.call("room_read", { room: 1 })).text).toContain(`sandbox failed: ${failure}`);
    expect((await board.call("view")).text).toContain(`sandbox failed: ${failure}`);
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
    expect(fixture.model.calls).toBe(0);

    // Act: fix the cause and explicitly retry with a message, still gated on readiness.
    await board.call("room_send", { room: 1, message: retry });
    await fixture.wait(retryStart.entered.promise, "retry sandbox start");
    expect((await board.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
    expect(fixture.model.calls).toBe(0);

    retryStart.release.resolve();
    await untilMcp(board.board, "retried manager's answer through room_read", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );

    // Assert: the original message is delivered first, not merely the retry acknowledgement.
    expect(fixture.model.requests[0]?.[0]).toContain(original);
  });

  test("stopping and starting Board with pre-admission work pending delivers the original once after readiness", async () => {
    // Arrange
    await using fixture = await createFixture();
    const original = "Draft the release notes";
    const firstStart = fixture.pauseStart();
    const first = await fixture.open();

    // Act: leave work pending before admission, then close the Board cleanly.
    await first.call("room_create", { message: original });
    await fixture.wait(firstStart.entered.promise, "first Board's sandbox start");
    expect((await first.call("room_read", { room: 1, limit: 20 })).text).toBe("Nothing yet.");
    expect(fixture.model.calls).toBe(0);

    const watch = first.board.watch(new AbortController().signal);
    expect((await watch.next()).done).toBe(false);
    const ending = watch.next();
    const closing = first.close();
    await fixture.wait(ending, "Board watch ending while shutting down");
    expect((await ending).done).toBe(true);
    firstStart.release.reject(new Error("Board stopped."));
    await fixture.wait(closing, "Board close after pending start");
    expect(fixture.model.calls).toBe(0);

    // Act: start a new Board on the same durable storage and repository, gated on readiness.
    const secondStart = fixture.pauseStart();
    const second = await fixture.open();
    await fixture.wait(secondStart.entered.promise, "resumed sandbox start after restart");
    expect(fixture.model.calls).toBe(0);
    secondStart.release.resolve();

    // Assert: exactly one original input reaches the provider exactly once after an MCP-visible answer and idle.
    await untilMcp(second.board, "MCP-visible final answer and idle room", async () => {
      const room = await second.call("room_read", { room: 1 });
      return room.text.includes(ANSWER) && room.text.includes("(open, idle)");
    });
    expect(fixture.model.calls).toBe(1);
    expect(fixture.model.requests.flat().filter((text) => text.includes(original))).toHaveLength(1);
  });

  test("a stale explicit sandbox read during close and reopen cannot stop the newly reopened sandbox", async () => {
    // Arrange
    await using fixture = await createFixture();
    const stopSeen = fixture.gate();
    fixture.vm.handlers.onStart = (call) => {
      if (call > 2) throw new Error(`unexpected sandbox start #${call}`);
    };
    fixture.vm.handlers.onStop = () => stopSeen.resolve();
    const board = await fixture.open();
    await board.call("room_create", { message: "Inspect the changes" });
    await untilMcp(board.board, "initial manager answer through room_read", async () =>
      (await board.call("room_read", { room: 1 })).text.includes(ANSWER),
    );
    await writeFile(join(fixture.vm.clone, "marker.txt"), "first marker\n");

    // Act: arm a one-shot gate after the next VM run's result is captured, then start an explicit read.
    const readEntered = fixture.gate();
    const oldRead = fixture.gate();
    fixture.vm.handlers.onRun = async () => {
      fixture.vm.handlers.onRun = undefined;
      readEntered.resolve();
      await oldRead.promise;
    };
    const staleRead = board.call("sandbox_diff", { room: 1 });
    await fixture.wait(readEntered.promise, "first sandbox_diff VM read");

    // Act: close and reopen while that read is in flight, then read again from the reopened sandbox.
    await board.call("room_close", { room: 1 });
    await fixture.wait(stopSeen.promise, "close task's sandbox stop");
    await board.call("room_reopen", { room: 1 });
    const reopenedRead = await board.call("sandbox_diff", { room: 1 });
    expect(reopenedRead.isError).toBe(false);
    expect(reopenedRead.text).toContain("marker.txt");

    oldRead.resolve();
    expect((await fixture.wait(staleRead, "stale sandbox_diff settling")).isError).toBe(true);

    // Assert: a fresh read after the stale read settles sees a marker added later, without a third sandbox.
    await writeFile(join(fixture.vm.clone, "second.txt"), "fresh after stale\n");
    const finalRead = await board.call("sandbox_diff", { room: 1 });
    expect(finalRead.isError).toBe(false);
    expect(finalRead.text).toContain("marker.txt");
    expect(finalRead.text).toContain("second.txt");
  });
});
