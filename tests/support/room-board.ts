import { spyOn } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, type FauxResponseFactory, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { type Board, openBoard } from "../../src/board/board.ts";
import * as microsandboxModule from "../../src/board/sandbox/microsandbox.ts";
import { loadConfig } from "../../src/config/load.ts";
import type { BoardPaths } from "../../src/config/paths.ts";
import { Auth } from "../../src/integrations/auth.ts";
import * as modelsModule from "../../src/integrations/models.ts";
import { mcpHandler } from "../../src/mcp/server.ts";
import { bounded, client } from "../mcp/support/client.ts";
import { createFakeVm, shell } from "./fake-vm.ts";

export { shell } from "./fake-vm.ts";
export const ANSWER = "Work complete.";
const MCP_TIMEOUT = 5000;
type Gate = ReturnType<typeof newGate>;
type FauxArgs = Parameters<FauxResponseFactory>;
export type FakeModelReply = (context: FauxArgs[0], options: FauxArgs[1]) => ReturnType<FauxResponseFactory>;

const newGate = () => {
  const value = Promise.withResolvers<void>();
  void value.promise.catch(() => {});
  return value;
};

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
        const handle = { board, call: client(mcpHandler(() => board)).call, close: () => (closing ??= board.close()) };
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
