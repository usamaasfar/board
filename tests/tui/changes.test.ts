import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import type { TUI } from "@earendil-works/pi-tui";
import * as pathsModule from "../../src/config/paths.ts";
import type { BoardView, RoomView } from "../../src/shared/overview.ts";
import type { ChangesState, Diff, FileChange, FileDiff } from "../../src/shared/sandbox.ts";
import { App } from "../../src/tui/app.ts";

const WAIT_MS = 5000;
const TOKEN = "test-token";
const TOKEN_PATH = "/virtual/board/token";

type PendingRequest = {
  readonly path: string;
  readonly params: URLSearchParams;
  readonly aborted: boolean;
  /** Adds one NDJSON value without closing the stream. */
  write(value: unknown): void;
  /** Sends one snapshot value and closes the stream. */
  respond(value: unknown): void;
  /** Sends the stream's error line and closes it. */
  fail(message: string): void;
};

const room = (overrides: Partial<RoomView> = {}): RoomView => ({
  id: 1,
  title: "Review changes",
  createdAt: Date.parse("2026-01-01T00:00:00Z"),
  activeAt: Date.parse("2026-01-01T00:00:00Z"),
  working: false,
  branch: "board/test/room-1",
  sandbox: "running",
  operations: [],
  sessions: [],
  tokens: 0,
  ...overrides,
});

const board = (rooms: RoomView[]): BoardView => ({
  name: "tui-test",
  cwd: "/tmp/workspace",
  statuses: [],
  workers: [],
  rooms,
  tasks: [],
  pages: [],
});

const filePatch = (path: string, before: string, after: string): FileDiff => ({
  patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${before}\n+${after}`,
  text: `${after}\n`,
});

const aChanged: FileChange = { path: "src/tui/app.ts", status: "M", added: 8, removed: 2 };
const bChanged: FileChange = { path: "src/tui/views/rooms.ts", status: "M", added: 4, removed: 1 };
const twoFiles: Diff = { files: [aChanged, bChanged], added: 12, removed: 3 };
const oneFile: Diff = { files: [aChanged], added: 8, removed: 2 };

const state = (revision: string, diff: Diff = twoFiles): ChangesState => ({ revision, base: "abc123", diff });

const okPatch = (change: FileChange, before: string, after: string, revision = "r1") => ({
  status: "ok" as const,
  path: change.path,
  change,
  file: filePatch(change.path, before, after),
  revision,
});

function createFixture(columns = 160, rows = 30) {
  let tokenReads = 0;
  let renders = 0;
  const requests: PendingRequest[] = [];
  const taken = new Set<PendingRequest>();
  const requestWaiters = new Set<() => void>();
  const renderWaiters = new Set<() => void>();

  const pathsSpy = spyOn(pathsModule, "boardPaths").mockReturnValue({
    dir: "/virtual/board",
    registration: "/virtual/board/board.json",
    token: TOKEN_PATH,
    lock: "/virtual/board/lock",
    pid: "/virtual/board/pid",
    log: "/virtual/board/board.log",
    auth: "/virtual/board/auth.json",
    data: "/virtual/board/board.sqlite",
    durable: "/virtual/board/durable.sqlite",
    clones: "/virtual/board/clones",
  });
  const realFile = Bun.file;
  const fileSpy = spyOn(Bun, "file").mockImplementation(((
    path: Parameters<typeof Bun.file>[0],
    options?: Parameters<typeof Bun.file>[1],
  ) => {
    if (String(path) === TOKEN_PATH) {
      tokenReads++;
      return { text: async () => TOKEN } as unknown as ReturnType<typeof Bun.file>;
    }
    return realFile(path, options);
  }) as typeof Bun.file);

  const encoder = new TextEncoder();
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input, init) => {
    const url = new URL(String(input));
    const signal = init?.signal;
    if (!signal) throw new Error(`Missing abort signal for ${url.pathname}.`);
    if (signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");

    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let closed = false;
    let aborted = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      try {
        controller?.close();
      } catch {
        // The stream was already cancelled by its reader.
      }
    };
    const write = (value: unknown) => {
      if (closed || !controller) throw new Error(`The stream for ${url.pathname} is closed.`);
      controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
    };
    const stream = new ReadableStream<Uint8Array>({
      start(sink) {
        controller = sink;
        if (signal.aborted) finish();
        else
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              finish();
            },
            { once: true },
          );
        const request: PendingRequest = {
          path: url.pathname,
          params: url.searchParams,
          get aborted() {
            return aborted;
          },
          write,
          respond(value) {
            write(value);
            finish();
          },
          fail(message) {
            write({ error: message });
            finish();
          },
        };
        requests.push(request);
        for (const wake of [...requestWaiters]) wake();
      },
      cancel() {
        finish();
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
  }) as typeof fetch);

  const tui = {
    terminal: { rows, columns },
    requestRender() {
      renders++;
      for (const wake of [...renderWaiters]) wake();
    },
  } as unknown as TUI;
  const app = new App(tui, { name: "tui-test", port: 43210 }, () => {});
  app.start();

  const screen = () => Bun.stripANSI(app.render(columns).join("\n"));
  const describeRequests = () =>
    requests.map((request) => `${request.path}?${request.params.toString()}`).join(", ") || "none";

  function take(match: (request: PendingRequest) => boolean, description: string): Promise<PendingRequest> {
    const existing = requests.find((request) => !taken.has(request) && match(request));
    if (existing) {
      taken.add(existing);
      return Promise.resolve(existing);
    }
    return new Promise<PendingRequest>((resolve, reject) => {
      function check() {
        const found = requests.find((request) => !taken.has(request) && match(request));
        if (!found) return;
        cleanup();
        taken.add(found);
        resolve(found);
      }
      function cleanup() {
        clearTimeout(timer);
        requestWaiters.delete(check);
      }
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${description}. Requests: ${describeRequests()}`));
      }, WAIT_MS);
      requestWaiters.add(check);
    });
  }

  function waitForScreen(description: string, check: (text: string) => boolean): Promise<void> {
    if (check(screen())) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      function inspect() {
        if (!check(screen())) return;
        cleanup();
        resolve();
      }
      function cleanup() {
        clearTimeout(timer);
        renderWaiters.delete(inspect);
      }
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${description}.\n${screen()}`));
      }, WAIT_MS);
      renderWaiters.add(inspect);
    });
  }

  async function until(check: () => boolean, description: string): Promise<void> {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      if (check()) return;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.\n${screen()}`);
      await Bun.sleep(10);
    }
  }

  async function overview(value: BoardView): Promise<PendingRequest> {
    const stream = await take((request) => request.path === "/board/overview", "overview stream");
    stream.write(value);
    return stream;
  }

  const changeRequests = () =>
    requests.filter((request) => request.path === "/board/detail" && request.params.get("kind") === "changes");
  const patchRequests = () =>
    requests.filter((request) => request.path === "/board/detail" && request.params.get("kind") === "patch");
  return {
    app,
    screen,
    take,
    waitForScreen,
    until,
    overview,
    changeRequests,
    patchRequests,
    requests,
    renders: () => renders,
    tokenReads: () => tokenReads,
    async [Symbol.asyncDispose]() {
      app.stop();
      fetchSpy.mockRestore();
      fileSpy.mockRestore();
      pathsSpy.mockRestore();
    },
  };
}

type Fixture = ReturnType<typeof createFixture>;

const isChanges = (request: PendingRequest) =>
  request.path === "/board/detail" && request.params.get("kind") === "changes";
const isPatch = (request: PendingRequest) => request.path === "/board/detail" && request.params.get("kind") === "patch";

/** Selects the sole room in Rooms, enters its conversation and opens its live changes stream. */
async function openConversation(fixture: Fixture) {
  const overview = await fixture.overview(board([room()]));
  await fixture.waitForScreen("room listed in Rooms", (text) => text.includes("#1 Review changes"));
  fixture.app.handleInput("l");
  const changes = await fixture.take(isChanges, "initial live changes stream");
  return { overview, changes };
}

/** Selects the sole room and opens its Changes view directly. */
async function openChanges(fixture: Fixture) {
  const overview = await fixture.overview(board([room()]));
  await fixture.waitForScreen("room listed in Rooms", (text) => text.includes("#1 Review changes"));
  fixture.app.handleInput("d");
  const changes = await fixture.take(isChanges, "changes stream");
  return { overview, changes };
}

describe("terminal changes view", () => {
  setDefaultTimeout(20_000);

  test("e expands and collapses queued conversation inputs", async () => {
    await using fixture = createFixture();
    await openConversation(fixture);
    const conversation = await fixture.take(
      (request) => request.path === "/board/detail" && request.params.get("kind") === "conversation",
      "conversation stream",
    );
    conversation.write({
      view: { conversation: { id: "conversation" }, entries: [], docs: {} },
      earlier: [],
      queued: [
        { from: "coding agent", text: "First queued instruction", mode: "steer" },
        { from: "coding agent", text: "Second distinct request", mode: "followUp" },
      ],
    });
    await fixture.waitForScreen("queue preview", (text) => text.includes("First queued instruction"));
    const expectPreview = (screen: string) => {
      expect(screen).toContain("First queued instruction");
      expect(screen).toContain("+1 more");
      expect(screen).toContain("Expand queue");
      expect(screen).not.toContain("Second distinct request");
      expect(screen).not.toContain("Collapse queue");
    };
    expectPreview(fixture.screen());

    fixture.app.handleInput("e");
    const expanded = fixture.screen();
    expect(expanded).toContain("First queued instruction");
    expect(expanded).toContain("Second distinct request");
    expect(expanded).toContain("Collapse queue");
    expect(expanded).not.toContain("+1 more");
    expect(expanded).not.toContain("Expand queue");

    fixture.app.handleInput("e");
    expectPreview(fixture.screen());
  });

  test("the room header shows fresh counts, singular grammar, empty and retained failures", async () => {
    await using fixture = createFixture();
    const { changes } = await openConversation(fixture);

    // First visit before a snapshot: just Sandbox, never a fake zero or no changes.
    expect(fixture.screen()).toContain("● Sandbox");
    expect(fixture.screen()).not.toContain("● Sandbox ·");
    expect(fixture.screen()).not.toContain("no changes");

    // Fresh snapshot: exact preview line in the conversation header.
    changes.write(state("r1", twoFiles));
    await fixture.waitForScreen("fresh two-file count", (text) => text.includes("● Sandbox · +12 −3 · 2 files"));
    expect(fixture.screen()).not.toContain("last checked");

    // Singular grammar and a successfully empty diff.
    changes.write(state("r2", oneFile));
    await fixture.waitForScreen("one-file count", (text) => text.includes("● Sandbox · +8 −2 · 1 file"));
    changes.write(state("r3", { files: [], added: 0, removed: 0 }));
    await fixture.waitForScreen("empty diff", (text) => text.includes("● Sandbox · no changes"));

    // A later failure keeps the last successful count exactly as it was rendered.
    changes.write(state("r4", twoFiles));
    await fixture.waitForScreen("count before failure", (text) => text.includes("● Sandbox · +12 −3 · 2 files"));
    changes.fail("watcher failed: too many directories");
    await fixture.until(() => changes.aborted === false, "changes stream to fail and close");
    await Bun.sleep(20);
    expect(fixture.screen()).toContain("● Sandbox · +12 −3 · 2 files");
    expect(fixture.screen()).not.toContain("last checked");
    expect(fixture.screen()).not.toContain("no changes");
    expect(fixture.screen()).not.toContain("+0");
  });

  test("a failure before any snapshot leaves just Sandbox, never no changes", async () => {
    await using fixture = createFixture();
    const { changes } = await openConversation(fixture);
    changes.fail("sandbox read failed: VM unavailable");
    await Bun.sleep(20);
    expect(fixture.screen()).toContain("● Sandbox");
    expect(fixture.screen()).not.toContain("● Sandbox ·");
    expect(fixture.screen()).not.toContain("no changes");
    expect(fixture.screen()).not.toContain("+0");
  });

  test("returning shows the cached count immediately, rendered exactly like a fresh one", async () => {
    await using fixture = createFixture();
    await fixture.overview(board([room({ id: 1, title: "First" }), room({ id: 2, title: "Second" })]));
    await fixture.waitForScreen("both rooms listed", (text) => text.includes("#1 First") && text.includes("#2 Second"));
    // Rooms list is newest first: #2 then #1. Select and explicitly open #1.
    fixture.app.handleInput("j");
    fixture.app.handleInput("l");
    const first = await fixture.take(
      (request) => isChanges(request) && request.params.get("room") === "1",
      "room 1 changes stream",
    );
    first.write(state("r1", twoFiles));
    await fixture.waitForScreen("room 1 count", (text) => text.includes("● Sandbox · +12 −3 · 2 files"));

    // Switch rooms with r: old stream aborts, new room starts with only Sandbox (no old count).
    fixture.app.handleInput("r");
    const second = await fixture.take(
      (request) => isChanges(request) && request.params.get("room") === "2",
      "room 2 changes stream",
    );
    await fixture.until(() => first.aborted, "room 1 changes stream abort");
    expect(fixture.screen()).toContain("● Sandbox");
    expect(fixture.screen()).not.toContain("+12 −3 · 2 files");
    expect(second.aborted).toBe(false);

    // Return to room 1: its cached count is immediate and identical to a fresh rendering.
    fixture.app.handleInput("r");
    const returned = await fixture.take(
      (request) => isChanges(request) && request.params.get("room") === "1" && request !== first,
      "room 1 fresh changes stream",
    );
    await fixture.until(() => second.aborted, "room 2 changes stream abort");
    expect(fixture.screen()).toContain("● Sandbox · +12 −3 · 2 files");
    expect(fixture.screen()).not.toContain("last checked");
    expect(fixture.screen()).not.toContain("checking");
    returned.write(state("r2", oneFile));
    await fixture.waitForScreen("fresh replacement count", (text) => text.includes("● Sandbox · +8 −2 · 1 file"));
    expect(fixture.screen()).not.toContain("+12 −3 · 2 files");
  });

  test("toggling conversation, Files and Changes keeps one changes subscription", async () => {
    await using fixture = createFixture();
    const { changes } = await openConversation(fixture);
    changes.write(state("r1", twoFiles));
    await fixture.waitForScreen("header count", (text) => text.includes("● Sandbox · +12 −3 · 2 files"));
    const mark = fixture.changeRequests().length;
    expect(mark).toBe(1);

    // Conversation -> Changes uses the same live state, no new changes request or abort.
    fixture.app.handleInput("d");
    const firstPatch = await fixture.take(isPatch, "first file patch");
    expect(fixture.changeRequests().length).toBe(1);
    expect(changes.aborted).toBe(false);
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    firstPatch.respond(okPatch(aChanged, "before a", "FRESH_A", "r1"));
    await fixture.waitForScreen("first patch", (text) => text.includes("FRESH_A"));

    // Changes -> Files -> Changes reuses the same changes stream.
    fixture.app.handleInput("d");
    expect(fixture.screen()).toContain("sandbox");
    expect(fixture.changeRequests().length).toBe(1);
    expect(changes.aborted).toBe(false);
    fixture.app.handleInput("d");
    expect(fixture.changeRequests().length).toBe(1);
    expect(changes.aborted).toBe(false);
    expect(fixture.screen()).toContain("src/tui/app.ts");

    // Files -> conversation (s closes the sandbox) keeps observing the same explicit room.
    fixture.app.handleInput("s");
    expect(fixture.changeRequests().length).toBe(1);
    expect(changes.aborted).toBe(false);
    expect(fixture.screen()).toContain("● Sandbox · +12 −3 · 2 files");
  });

  test("sidebar highlighting alone does not start observation, while a jump does", async () => {
    await using fixture = createFixture();
    await fixture.overview(board([room()]));
    await fixture.waitForScreen("room listed", (text) => text.includes("#1 Review changes"));
    // Move focus to the sidebar and highlight the open room section.
    fixture.app.handleInput("\x1b[Z");
    fixture.app.handleInput("j");
    await Bun.sleep(30);
    expect(fixture.changeRequests()).toHaveLength(0);
    expect(fixture.screen()).toContain("Review changes");

    // `/` jump to room 1 is an explicit open and starts observing it.
    fixture.app.handleInput("/");
    fixture.app.handleInput("1");
    fixture.app.handleInput("\r");
    const stream = await fixture.take(isChanges, "jump-opened room changes stream");
    expect(stream.params.get("room")).toBe("1");
    expect(stream.aborted).toBe(false);
  });

  test("selecting another changed file reads only its patch and never flashes the list", async () => {
    await using fixture = createFixture();
    const { changes } = await openChanges(fixture);
    changes.write(state("r1", twoFiles));
    const firstPatch = await fixture.take(isPatch, "first file patch");
    expect(firstPatch.params.get("path")).toBe("src/tui/app.ts");
    firstPatch.respond(okPatch(aChanged, "before a", "PATCH_A_OLD", "r1"));
    await fixture.waitForScreen("first patch shown", (text) => text.includes("PATCH_A_OLD"));
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("src/tui/views/rooms.ts");
    // Preview layout: selected marker and status spacing, right-aligned per-file counts.
    expect(fixture.screen()).toMatch(/› {2}M {2}src\/tui\/app\.ts\s+\+8 −2/);
    expect(fixture.screen()).toMatch(/ {3}M {2}src\/tui\/views\/rooms\.ts\s+\+4 −1/);
    const summary = fixture.changeRequests().length;

    // Move to the second changed file: only a lazy patch read, list/count stay on screen.
    fixture.app.handleInput("j");
    const secondPatch = await fixture.take(
      (request) => isPatch(request) && request.params.get("path") === "src/tui/views/rooms.ts",
      "second file patch",
    );
    expect(fixture.changeRequests().length).toBe(summary);
    expect(changes.aborted).toBe(false);
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("src/tui/views/rooms.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    expect(fixture.screen()).not.toContain("PATCH_A_OLD");
    expect(fixture.screen()).not.toContain("No changes");
    secondPatch.respond(okPatch(bChanged, "before b", "PATCH_B_NEW", "r1"));
    await fixture.waitForScreen("second patch shown", (text) => text.includes("PATCH_B_NEW"));
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    expect(fixture.changeRequests().length).toBe(summary);
  });

  test.each([72, 120])("another room's overview update preserves patch scrolling at %i columns", async (columns) => {
    await using fixture = createFixture(columns);
    const inspected = room();
    const other = room({ id: 2, title: "Other room" });
    const overview = await fixture.overview(board([inspected, other]));
    await fixture.waitForScreen("other room listed", (text) => text.includes("#2 Other room"));
    for (const key of ["/", "1", "\r", "d"]) fixture.app.handleInput(key);
    const changes = await fixture.take(isChanges, "inspected room changes stream");
    const lines = Array.from({ length: 45 }, (_, i) => `PATCH_ROW_${i + 1}_END`);
    const change = { ...aChanged, added: lines.length, removed: 0 };
    changes.write(state("r1", { files: [change], added: lines.length, removed: 0 }));
    const patch = await fixture.take(isPatch, "selected patch");
    patch.respond({
      status: "ok",
      path: change.path,
      change,
      revision: "r1",
      file: {
        patch: `diff --git a/${change.path} b/${change.path}\n@@ -0,0 +1,${lines.length} @@\n+${lines.join("\n+")}`,
        text: `${lines.join("\n")}\n`,
      },
    });
    fixture.app.handleInput("\x1b[C");
    await fixture.waitForScreen(
      "focused patch",
      (text) => text.includes("PATCH_ROW_1_END") && text.includes("↑↓ Scroll"),
    );
    const reads = fixture.requests.length;
    const renders = fixture.renders();

    // The selected room and its changes revision are unchanged; only the other room starts working.
    overview.write(board([inspected, { ...other, working: true }]));
    await fixture.until(() => fixture.renders() > renders, "other room's overview to render");
    const afterOverview = fixture.screen();
    fixture.app.handleInput("\x1b[B");
    await Bun.sleep(0);

    expect(fixture.requests.slice(reads).map((request) => request.params.get("kind"))).toEqual([]);
    expect(afterOverview).toContain("↑↓ Scroll");
    expect(afterOverview).toContain("PATCH_ROW_1_END");
    expect(fixture.screen()).toContain("↑↓ Scroll");
    expect(fixture.screen()).toContain("PATCH_ROW_2_END");
    expect(fixture.screen()).not.toContain("PATCH_ROW_1_END");
    expect(changes.aborted).toBe(false);
  });

  test("returning to a patch with - restores its focus after a fresh changes snapshot", async () => {
    await using fixture = createFixture(72);
    await fixture.overview(board([room(), room({ id: 2, title: "Other room" })]));
    await fixture.waitForScreen("rooms listed", (text) => text.includes("#2 Other room"));
    for (const key of ["/", "1", "\r", "d"]) fixture.app.handleInput(key);
    const changes = await fixture.take(isChanges, "room 1 changes stream");
    changes.write(state("r1"));
    const patch = await fixture.take(isPatch, "selected patch");
    patch.respond(okPatch(aChanged, "before", "PATCH_BEFORE", "r1"));
    fixture.app.handleInput("l");
    await fixture.waitForScreen("focused patch", (text) => text.includes("PATCH_BEFORE") && text.includes("↑↓ Scroll"));

    for (const key of ["/", "2", "\r"]) fixture.app.handleInput(key);
    expect(changes.aborted).toBe(true);
    fixture.app.handleInput("-");
    const resumed = await fixture.take(
      (request) => isChanges(request) && request.params.get("room") === "1",
      "fresh room 1 changes stream on return",
    );
    resumed.write(state("r2"));
    const refreshedPatch = await fixture.take(isPatch, "fresh patch on return");
    refreshedPatch.respond(okPatch(aChanged, "before", "PATCH_AFTER", "r2"));
    expect(fixture.screen()).toContain("↑↓ Scroll");
    await fixture.waitForScreen("restored patch", (text) => text.includes("PATCH_AFTER"));
  });

  test("losing a focused patch's path returns focus to the Changes list", async () => {
    await using fixture = createFixture(72);
    const { changes } = await openChanges(fixture);
    changes.write(state("r1"));
    const patch = await fixture.take(isPatch, "selected patch");
    patch.respond(okPatch(aChanged, "before", "REMOVED_PATCH", "r1"));
    fixture.app.handleInput("l");
    await fixture.waitForScreen(
      "focused patch",
      (text) => text.includes("REMOVED_PATCH") && text.includes("↑↓ Scroll"),
    );

    changes.write(state("r2", { files: [bChanged], added: bChanged.added, removed: bChanged.removed }));
    const replacement = await fixture.take(isPatch, "surviving file's patch");
    expect(replacement.params.get("path")).toBe(bChanged.path);
    const screen = fixture.screen();
    expect(screen).toContain("src/tui/views/rooms.ts");
    expect(screen).toContain("↑↓ Select · → Read");
    expect(screen).toContain("← Files");
    expect(screen).not.toContain("REMOVED_PATCH");
  });

  test("watcher revisions update list, header and selected patch; same counts still re-request it", async () => {
    await using fixture = createFixture();
    const { changes } = await openConversation(fixture);
    changes.write(state("r1", twoFiles));
    await fixture.waitForScreen("initial header", (text) => text.includes("● Sandbox · +12 −3 · 2 files"));
    fixture.app.handleInput("d");
    const patch1 = await fixture.take(isPatch, "initial selected patch");
    patch1.respond(okPatch(aChanged, "before a", "A_V1", "r1"));
    await fixture.waitForScreen("initial patch", (text) => text.includes("A_V1"));

    // Unrelated-file churn: total changes, selected entry does not; old text stays with Updating until fresh.
    const bBigger: FileChange = { path: "src/tui/views/rooms.ts", status: "M", added: 5, removed: 2 };
    const churn: Diff = { files: [aChanged, bBigger], added: 13, removed: 4 };
    changes.write(state("r2", churn));
    const patch2 = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "r2",
      "selected patch for revision r2",
    );
    expect(fixture.screen()).toContain("+13 −4 · 2 files");
    expect(fixture.screen()).toContain("A_V1");
    expect(fixture.screen()).toContain("Updating…");
    expect(fixture.screen()).not.toContain("No changes");
    patch2.respond(okPatch(aChanged, "before a", "A_V2", "r2"));
    await fixture.waitForScreen(
      "churn patch refreshed",
      (text) => text.includes("A_V2") && !text.includes("Updating…"),
    );

    // Same file counts, new revision: still re-requests the selected patch.
    changes.write(state("r3", churn));
    const patch3 = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "r3",
      "selected patch for same-count revision r3",
    );
    expect(fixture.screen()).toContain("Updating…");
    patch3.respond(okPatch(aChanged, "before a", "A_V3", "r3"));
    await fixture.waitForScreen("same-count patch refreshed", (text) => text.includes("A_V3"));

    // An unselected path disappears: the surviving selection gets its patch at the new revision.
    changes.write(state("r4", oneFile));
    const patch4 = await fixture.take(
      (request) => isPatch(request) && request.params.get("path") === "src/tui/app.ts" && request !== patch3,
      "replacement selection patch",
    );
    expect(fixture.screen()).not.toContain("src/tui/views/rooms.ts");
    expect(fixture.screen()).toContain("+8 −2 · 1 file");
    patch4.respond(okPatch(aChanged, "before a", "A_V4", "r4"));
    await fixture.waitForScreen("replacement patch", (text) => text.includes("A_V4"));

    // Back to the conversation, the header shows the latest shared count.
    fixture.app.handleInput("s");
    expect(fixture.screen()).toContain("● Sandbox · +8 −2 · 1 file");
  });

  test("mismatched and stale patch outcomes are never shown as current and do not stick", async () => {
    await using fixture = createFixture();
    const { changes } = await openChanges(fixture);
    changes.write(state("r1", twoFiles));
    const first = await fixture.take(isPatch, "first selected patch");
    const staleChange: FileChange = { ...aChanged, added: 999 };
    first.respond(okPatch(staleChange, "before a", "WRONG_REVISION_TEXT", "r1"));
    await fixture.waitForScreen("mismatched patch discarded", (text) => !text.includes("WRONG_REVISION_TEXT"));
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).not.toContain("No changes");
    expect(fixture.screen()).not.toContain("sandbox read failed");

    // A new revision re-requests the patch and accepts the matching entry.
    changes.write(state("r2", twoFiles));
    const second = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "r2",
      "r2 patch request",
    );
    second.respond({ status: "stale" });
    await Bun.sleep(20);
    expect(fixture.screen()).not.toContain("WRONG_REVISION_TEXT");
    expect(fixture.screen()).not.toContain("No changes");
    expect(fixture.screen()).not.toContain("failed");
    changes.write(state("r3", twoFiles));
    const third = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "r3",
      "r3 patch request",
    );
    third.respond(okPatch(aChanged, "before a", "GOOD_R3", "r3"));
    await fixture.waitForScreen("matching patch shown", (text) => text.includes("GOOD_R3"));
    expect(fixture.screen()).not.toContain("WRONG_REVISION_TEXT");
  });

  test("stream and patch failures keep the list/count and never claim No changes", async () => {
    await using fixture = createFixture();
    const { changes } = await openChanges(fixture);
    changes.write(state("r1", twoFiles));
    const patch = await fixture.take(isPatch, "selected patch");
    patch.respond(okPatch(aChanged, "before a", "PATCH_OK", "r1"));
    await fixture.waitForScreen("patch visible", (text) => text.includes("PATCH_OK"));

    // Patch failure is shown only in the patch pane; list and counts remain.
    fixture.app.handleInput("j");
    const patchB = await fixture.take(
      (request) => isPatch(request) && request.params.get("path") === "src/tui/views/rooms.ts",
      "second file patch",
    );
    patchB.fail("patch read failed: VM unavailable");
    await fixture.waitForScreen("patch failure", (text) => text.includes("patch read failed: VM unavailable"));
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("src/tui/views/rooms.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    expect(fixture.screen()).not.toContain("No changes");

    // Later changes-stream failure keeps the last list and count visible.
    changes.fail("watcher failed");
    await Bun.sleep(20);
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("src/tui/views/rooms.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    expect(fixture.screen()).not.toContain("No changes");
    expect(fixture.screen()).not.toContain("last checked");
  });

  test("Ctrl+R forces one fresh snapshot without dropping the live changes watcher", async () => {
    await using fixture = createFixture();
    const { changes } = await openChanges(fixture);
    changes.write(state("r1", twoFiles));
    const patch = await fixture.take(isPatch, "selected patch");
    patch.respond(okPatch(aChanged, "before a", "BEFORE_REFRESH", "r1"));
    await fixture.waitForScreen("patch", (text) => text.includes("BEFORE_REFRESH"));
    expect(fixture.changeRequests().length).toBe(1);

    fixture.app.handleInput("\x12");
    const forced = await fixture.take(
      (request) => isChanges(request) && request !== changes,
      "short-lived force-fresh changes subscription",
    );
    expect(fixture.changeRequests().length).toBe(2);
    expect(changes.aborted).toBe(false);
    // Cached list/count stays visible while the fresh revision is computed.
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    expect(fixture.screen()).not.toContain("No changes");

    const refreshed = state("r2", oneFile);
    forced.write(refreshed);
    changes.write(refreshed);
    await fixture.until(() => forced.aborted, "short-lived force subscription to abort");
    const patch2 = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "r2",
      "patch re-request after forced revision",
    );
    expect(changes.aborted).toBe(false);
    expect(fixture.changeRequests().length).toBe(2);
    patch2.respond(okPatch(aChanged, "before a", "AFTER_REFRESH", "r2"));
    await fixture.waitForScreen("refreshed view", (text) => text.includes("AFTER_REFRESH"));
    expect(fixture.screen()).toContain("+8 −2 · 1 file");
    expect(fixture.screen()).toContain("src/tui/app.ts");
  });

  test("a closed retained room has no conversation watcher; explicit Changes is one fresh snapshot", async () => {
    await using fixture = createFixture();
    await fixture.overview(
      board([
        room({
          closedAt: Date.parse("2026-01-02T00:00:00Z"),
          sandbox: "idle",
        }),
      ]),
    );
    await fixture.waitForScreen("closed room listed", (text) => text.includes("#1 Review changes"));
    fixture.app.handleInput("l");
    await Bun.sleep(30);
    // Closed conversation never opens a changes stream (no watcher); header stays just Sandbox.
    expect(fixture.changeRequests()).toHaveLength(0);
    expect(fixture.screen()).toContain("● Sandbox");
    expect(fixture.screen()).not.toContain("● Sandbox ·");

    fixture.app.handleInput("d");
    const oneShot = await fixture.take(isChanges, "closed room one-shot changes snapshot");
    oneShot.respond(state("closed-1", twoFiles));
    const patch = await fixture.take(isPatch, "closed room lazy patch");
    expect(patch.params.get("path")).toBe("src/tui/app.ts");
    patch.respond(okPatch(aChanged, "before a", "CLOSED_PATCH", "closed-1"));
    await fixture.waitForScreen(
      "closed changes shown",
      (text) => text.includes("CLOSED_PATCH") && text.includes("+12 −3 · 2 files"),
    );
    expect(fixture.changeRequests()).toHaveLength(1);

    // Ctrl+R in a closed Changes view restarts the one-shot snapshot; no live watcher is added.
    fixture.app.handleInput("\x12");
    const refreshed = await fixture.take(
      (request) => isChanges(request) && request !== oneShot,
      "fresh closed one-shot snapshot",
    );
    expect(fixture.changeRequests()).toHaveLength(2);
    refreshed.respond(state("closed-2", oneFile));
    const patch2 = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "closed-2",
      "closed patch for refreshed snapshot",
    );
    patch2.respond(okPatch(aChanged, "before a", "CLOSED_PATCH_2", "closed-2"));
    await fixture.waitForScreen(
      "refreshed closed changes",
      (text) => text.includes("CLOSED_PATCH_2") && text.includes("+8 −2 · 1 file"),
    );
    expect(fixture.changeRequests()).toHaveLength(2);
  });

  test("an expired selection clears its cache and subsequent refresh doesn't inspect it", async () => {
    await using fixture = createFixture();
    const { overview, changes } = await openChanges(fixture);
    changes.write(state("r1", twoFiles));
    const patch = await fixture.take(isPatch, "selected patch");
    patch.respond(okPatch(aChanged, "before a", "PATCH", "r1"));
    await fixture.waitForScreen("changes shown", (text) => text.includes("src/tui/app.ts"));
    const beforeExpiry = fixture.changeRequests().length;

    overview.write(
      board([
        room({
          closedAt: Date.parse("2026-01-02T00:00:00Z"),
          expired: true,
          sandbox: "none",
        }),
      ]),
    );
    await fixture.waitForScreen(
      "expired room selection cleared",
      (text) => text.includes("closed") && !text.includes("src/tui/app.ts") && !text.includes("Changes"),
    );
    expect(fixture.changeRequests().length).toBe(beforeExpiry);
    expect(changes.aborted).toBe(true);

    const readsBeforeRefresh = fixture.tokenReads();
    fixture.app.handleInput("\x12");
    expect(fixture.tokenReads()).toBe(readsBeforeRefresh);
    expect(fixture.changeRequests().length).toBe(beforeExpiry);
    expect(fixture.screen()).not.toContain("src/tui/app.ts");
    expect(fixture.screen()).not.toContain("Changes");
    expect(fixture.screen()).toContain("closed");
  });

  test("switching rooms aborts pending changes and patch streams and retains no old list", async () => {
    await using fixture = createFixture();
    await fixture.overview(board([room({ id: 1, title: "First" }), room({ id: 2, title: "Second" })]));
    await fixture.waitForScreen("both rooms", (text) => text.includes("#1 First") && text.includes("#2 Second"));
    fixture.app.handleInput("j");
    fixture.app.handleInput("d");
    const oldChanges = await fixture.take(
      (request) => isChanges(request) && request.params.get("room") === "1",
      "room 1 changes stream",
    );
    oldChanges.write(state("r1", twoFiles));
    const oldPatch = await fixture.take(isPatch, "room 1 pending patch");
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");

    // Explicit r cycles to room 2; old live stream and pending patch abort, old list/patch disappear.
    fixture.app.handleInput("r");
    await fixture.until(() => oldChanges.aborted && oldPatch.aborted, "room 1 streams to abort");
    const newChanges = await fixture.take(
      (request) => isChanges(request) && request.params.get("room") === "2",
      "room 2 changes stream",
    );
    expect(newChanges.aborted).toBe(false);
    expect(fixture.screen()).not.toContain("src/tui/app.ts");
    expect(fixture.screen()).not.toContain("src/tui/views/rooms.ts");
    expect(fixture.screen()).not.toContain("+12 −3 · 2 files");
  });

  test("a watcherless closed patch mismatch refreshes once, then shows Patch is stale", async () => {
    await using fixture = createFixture();
    await fixture.overview(
      board([
        room({
          closedAt: Date.parse("2026-01-02T00:00:00Z"),
          sandbox: "idle",
        }),
      ]),
    );
    await fixture.waitForScreen("closed room listed", (text) => text.includes("#1 Review changes"));
    fixture.app.handleInput("d");
    const snapshot = await fixture.take(isChanges, "closed room changes snapshot");
    snapshot.respond(state("closed-1", twoFiles));
    const firstPatch = await fixture.take(isPatch, "first closed patch");
    const staleChange: FileChange = { ...aChanged, added: 999 };
    firstPatch.respond(okPatch(staleChange, "before a", "WRONG_1", "closed-1"));

    // Watcherless mismatch triggers exactly one fresh one-shot snapshot.
    const refreshed = await fixture.take(
      (request) => isChanges(request) && request !== snapshot,
      "watcherless mismatch retry snapshot",
    );
    expect(fixture.changeRequests()).toHaveLength(2);
    expect(fixture.screen()).not.toContain("WRONG_1");
    refreshed.respond(state("closed-2", twoFiles));
    const secondPatch = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "closed-2",
      "closed patch after retry snapshot",
    );
    secondPatch.respond(okPatch(staleChange, "before a", "WRONG_2", "closed-2"));

    await fixture.waitForScreen("stale patch placeholder", (text) => text.includes("Patch is stale."));
    expect(fixture.screen()).not.toContain("WRONG_2");
    expect(fixture.screen()).toContain("src/tui/app.ts");
    expect(fixture.screen()).toContain("+12 −3 · 2 files");
    await Bun.sleep(20);
    expect(fixture.changeRequests()).toHaveLength(2);
  });

  test("Changes for a room whose sandbox was removed says so without asking for a stream", async () => {
    await using fixture = createFixture();
    await fixture.overview(
      board([room({ closedAt: Date.parse("2026-01-02T00:00:00Z"), expired: true, sandbox: "none" })]),
    );
    await fixture.waitForScreen("expired room listed", (text) => text.includes("#1 Review changes"));
    fixture.app.handleInput("d");
    await fixture.waitForScreen("removed sandbox message", (text) => text.includes("Sandbox was removed"));
    expect(fixture.changeRequests()).toHaveLength(0);
    expect(fixture.patchRequests()).toHaveLength(0);
    expect(fixture.screen()).not.toContain("No changes");
    // Ctrl+R has nothing to refresh or wake for a removed sandbox.
    fixture.app.handleInput("\x12");
    await Bun.sleep(20);
    expect(fixture.changeRequests()).toHaveLength(0);
    expect(fixture.screen()).toContain("Sandbox was removed");
  });

  test("the selected conversation follows again after the Board returns, even if it failed while away", async () => {
    await using fixture = createFixture();
    const first = await fixture.overview(board([room({ id: 1, title: "First" }), room({ id: 2, title: "Second" })]));
    await fixture.waitForScreen("both rooms", (text) => text.includes("#1 First") && text.includes("#2 Second"));
    // The selected Rooms row is followed even before it's opened; opening moves to the other room.
    const initial = await fixture.take(
      (request) => request.path === "/board/detail" && request.params.get("kind") === "conversation",
      "selected Rooms row's conversation",
    );
    expect(initial.params.get("room")).toBe("2");
    fixture.app.handleInput("j");
    fixture.app.handleInput("l");
    const conversation = await fixture.take(
      (request) =>
        request.path === "/board/detail" &&
        request.params.get("kind") === "conversation" &&
        request.params.get("room") === "1",
      "room 1 conversation",
    );

    // The Board goes away and the overview stream fails.
    first.fail("The Board is stopping.");
    await fixture.waitForScreen("disconnected", (text) => text.includes("Disconnected from tui-test"));

    // While it's away, the selection moves and that detail stream fails too.
    fixture.app.handleInput("r");
    const failed = await fixture.take(
      (request) =>
        request.path === "/board/detail" && request.params.get("kind") === "conversation" && request !== conversation,
      "detail requested while disconnected",
    );
    expect(failed.params.get("room")).toBe("2");
    failed.fail("Unable to connect.");
    await Bun.sleep(20);

    // The Board is back: the new overview arrives and the selected conversation follows from current values.
    const second = await fixture.take(
      (request) => request.path === "/board/overview" && request !== first,
      "reconnected overview stream",
    );
    second.write(board([room({ id: 1, title: "First" }), room({ id: 2, title: "Second" })]));
    const fresh = await fixture.take(
      (request) =>
        request.path === "/board/detail" &&
        request.params.get("kind") === "conversation" &&
        request !== conversation &&
        request !== failed,
      "conversation followed again after reconnect",
    );
    expect(fresh.params.get("room")).toBe("2");
    fresh.write({
      view: { conversation: { id: "conversation" }, entries: [], docs: {} },
      earlier: [],
      queued: [{ from: "coding agent", text: "Still here", mode: "steer" }],
    });
    await fixture.waitForScreen(
      "reconnected conversation",
      (text) => text.includes("#2 Second") && text.includes("Still here") && !text.includes("Room disconnected"),
    );
  });

  test("a room closing while its Changes view is open takes one fresh snapshot, and reopening follows it live", async () => {
    await using fixture = createFixture();
    const { overview, changes } = await openChanges(fixture);
    changes.write(state("r1", twoFiles));
    const patch = await fixture.take(isPatch, "open room's selected patch");
    patch.respond(okPatch(aChanged, "before a", "OPEN_PATCH", "r1"));
    await fixture.waitForScreen("open room's patch", (text) => text.includes("OPEN_PATCH"));

    // The room closes: its watcher stream ends, and the overview reports the closed room.
    changes.fail("Room #1's sandbox stopped.");
    overview.write(board([room({ closedAt: Date.parse("2026-01-02T00:00:00Z"), sandbox: "idle" })]));
    const snapshot = await fixture.take(
      (request) => isChanges(request) && request !== changes,
      "closed room's one fresh snapshot",
    );
    // The last successful count stays in the heading while the snapshot loads, never a fake zero or `no changes`.
    await fixture.waitForScreen("cached count while loading", (text) => text.includes("+12 −3 · 2 files"));
    expect(fixture.screen()).not.toContain("no changes");
    snapshot.respond(state("closed-1", oneFile));
    const closedPatch = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "closed-1",
      "closed snapshot's patch",
    );
    closedPatch.respond(okPatch(aChanged, "before a", "CLOSED_PATCH", "closed-1"));
    await fixture.waitForScreen(
      "closed snapshot shown",
      (text) => text.includes("CLOSED_PATCH") && text.includes("+8 −2 · 1 file"),
    );
    expect(fixture.changeRequests()).toHaveLength(2);

    // Reopening the room restores one live changes stream for the still-open view.
    overview.write(board([room()]));
    const live = await fixture.take(
      (request) => isChanges(request) && request !== changes && request !== snapshot,
      "reopened room's live changes stream",
    );
    live.write(state("r2", twoFiles));
    const livePatch = await fixture.take(
      (request) => isPatch(request) && request.params.get("revision") === "r2",
      "reopened room's patch",
    );
    livePatch.respond(okPatch(aChanged, "before a", "LIVE_AGAIN", "r2"));
    await fixture.waitForScreen(
      "live revision shown",
      (text) => text.includes("LIVE_AGAIN") && text.includes("+12 −3 · 2 files"),
    );
    expect(fixture.changeRequests()).toHaveLength(3);
    expect(live.aborted).toBe(false);
  });

  test("hunkless patches say binary only for binary files, not for an empty new file or a mode change", async () => {
    await using fixture = createFixture();
    const { changes } = await openChanges(fixture);
    const empty: FileChange = { path: "empty.txt", status: "A", added: 0, removed: 0 };
    const mode: FileChange = { path: "run.sh", status: "M", added: 0, removed: 0 };
    changes.write(state("r1", { files: [empty, mode], added: 0, removed: 0 }));
    const first = await fixture.take(isPatch, "empty new file's patch");
    first.respond({
      status: "ok",
      path: empty.path,
      change: empty,
      revision: "r1",
      file: { patch: "diff --git a/empty.txt b/empty.txt\nnew file mode 100644\nindex 0000000..e69de29\n" },
    });
    await fixture.waitForScreen("empty file pane", (text) => text.includes("No changes."));
    expect(fixture.screen()).not.toContain("A binary file.");

    fixture.app.handleInput("j");
    const second = await fixture.take(
      (request) => isPatch(request) && request.params.get("path") === "run.sh",
      "mode-only change's patch",
    );
    second.respond({
      status: "ok",
      path: mode.path,
      change: mode,
      revision: "r1",
      file: { patch: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n" },
    });
    await Bun.sleep(20);
    expect(fixture.screen()).toContain("run.sh");
    expect(fixture.screen()).toContain("No changes.");
    expect(fixture.screen()).not.toContain("A binary file.");

    const binary: FileChange = { path: "logo.png", status: "M", added: 0, removed: 0 };
    changes.write(state("r2", { files: [binary], added: 0, removed: 0 }));
    const third = await fixture.take(
      (request) => isPatch(request) && request.params.get("path") === "logo.png",
      "binary file's patch",
    );
    third.respond({
      status: "ok",
      path: binary.path,
      change: binary,
      revision: "r2",
      file: {
        patch:
          "diff --git a/logo.png b/logo.png\nindex 0f49c4a..ba01f6b 100644\nBinary files a/logo.png and b/logo.png differ\n",
      },
    });
    await fixture.waitForScreen("binary file pane", (text) => text.includes("A binary file."));
  });

  test("the jump prompt types pasted text without escape sequences", async () => {
    await using fixture = createFixture();
    await fixture.overview(board([room()]));
    await fixture.waitForScreen("room listed", (text) => text.includes("#1 Review changes"));
    fixture.app.handleInput("/");
    await fixture.waitForScreen("jump prompt", (text) => text.includes("enter Jump · esc Cancel"));

    // An arrow key isn't text.
    fixture.app.handleInput("\u001b[A");
    expect(fixture.screen()).toContain("/ 14 room");

    // A bracketed paste, color codes and all, fills the prompt with its printable text.
    fixture.app.handleInput("\u001b[200~\u001b[31m1\u001b[0m\u001b[201~");
    expect(fixture.screen()).toContain("/ 1▌");
    fixture.app.handleInput("\x7f");
    expect(fixture.screen()).not.toContain("/ 1▌");
    fixture.app.handleInput("\u001b[200~1\u001b[201~");
    fixture.app.handleInput("\r");
    const stream = await fixture.take(isChanges, "pasted jump's changes stream");
    expect(stream.params.get("room")).toBe("1");
  });

  test("the help key list pages with PageUp and PageDown on a short terminal", async () => {
    await using fixture = createFixture(100, 12);
    await fixture.overview(board([room()]));
    await fixture.waitForScreen("room listed", (text) => text.includes("#1 Review changes"));
    // The full-screen TUI must leave PageUp/PageDown to the viewer, which draws its own panes.
    expect(fixture.app.capturesViewportInput).toBe(true);

    fixture.app.handleInput("?");
    await fixture.waitForScreen("help", (text) => text.includes("Navigate"));
    expect(fixture.screen()).not.toContain("Jump and quit");
    fixture.app.handleInput("\u001b[6~");
    expect(fixture.screen()).not.toContain("Navigate");
    expect(fixture.screen()).toContain("Sections");
    expect(fixture.screen()).toContain("? / esc Close");
    fixture.app.handleInput("\u001b[5~");
    expect(fixture.screen()).toContain("Navigate");
  });
});
