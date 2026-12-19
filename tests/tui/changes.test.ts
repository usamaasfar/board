import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import type { TUI } from "@earendil-works/pi-tui";
import * as pathsModule from "../../src/config/paths.ts";
import type { BoardView, RoomView } from "../../src/shared/overview.ts";
import type { Changes, FileChange, FileDiff } from "../../src/shared/sandbox.ts";
import { App } from "../../src/tui/app.ts";

const WAIT_MS = 5000;
const TOKEN = "test-token";
const TOKEN_PATH = "/virtual/board/token";

type PendingRequest = {
  readonly path: string;
  readonly params: URLSearchParams;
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

function createFixture() {
  let tokenReads = 0;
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
        else signal.addEventListener("abort", finish, { once: true });
        requests.push({
          path: url.pathname,
          params: url.searchParams,
          write,
          respond(value) {
            write(value);
            finish();
          },
          fail(message) {
            write({ error: message });
            finish();
          },
        });
        for (const wake of [...requestWaiters]) wake();
      },
      cancel() {
        finish();
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
  }) as typeof fetch);

  const tui = {
    terminal: { rows: 30, columns: 120 },
    requestRender() {
      for (const wake of [...renderWaiters]) wake();
    },
  } as unknown as TUI;
  const app = new App(tui, { name: "tui-test", port: 43210 }, () => {});
  app.start();

  const screen = () => Bun.stripANSI(app.render(120).join("\n"));
  const describeRequests = () =>
    requests.map((request) => `${request.path}?${request.params.toString()}`).join(", ") || "none";

  function take(match: (request: PendingRequest) => boolean, description: string): Promise<PendingRequest> {
    const existing = requests.find((request) => !taken.has(request) && match(request));
    if (existing) {
      taken.add(existing);
      return Promise.resolve(existing);
    }
    return new Promise<PendingRequest>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      function check() {
        const found = requests.find((request) => !taken.has(request) && match(request));
        if (!found) return;
        cleanup();
        taken.add(found);
        resolve(found);
      }
      function cleanup() {
        if (timer !== undefined) clearTimeout(timer);
        requestWaiters.delete(check);
      }
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${description}. Requests: ${describeRequests()}`));
      }, WAIT_MS);
      requestWaiters.add(check);
    });
  }

  function waitForScreen(description: string, check: (text: string) => boolean): Promise<void> {
    if (check(screen())) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      function inspect() {
        if (!check(screen())) return;
        cleanup();
        resolve();
      }
      function cleanup() {
        if (timer !== undefined) clearTimeout(timer);
        renderWaiters.delete(inspect);
      }
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${description}.\n${screen()}`));
      }, WAIT_MS);
      renderWaiters.add(inspect);
    });
  }

  async function overview(value: BoardView): Promise<PendingRequest> {
    const stream = await take((request) => request.path === "/board/overview", "overview stream");
    stream.write(value);
    return stream;
  }

  return {
    app,
    screen,
    take,
    waitForScreen,
    overview,
    tokenReads: () => tokenReads,
    changeRequests: () =>
      requests.filter((request) => request.path === "/board/detail" && request.params.get("kind") === "changes"),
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

const aChanged: FileChange = { path: "a.txt", status: "M", added: 1, removed: 1 };
const bChanged: FileChange = { path: "b.txt", status: "M", added: 1, removed: 1 };

/** Selects the sole room, presses `d`, and answers its summary and first file patch reads. */
async function openChanges(fixture: Fixture) {
  const overview = await fixture.overview(board([room()]));
  await fixture.waitForScreen("room selected in Rooms", (text) => text.includes("#1 Review changes"));

  fixture.app.handleInput("d");
  const summaryRequest = await fixture.take(
    (request) => isChanges(request) && !request.params.has("path"),
    "initial changes summary read",
  );
  const summary: Changes = { base: "abc123", diff: { files: [aChanged, bChanged], added: 2, removed: 2 } };
  summaryRequest.respond(summary);

  const patchRequest = await fixture.take(
    (request) => isChanges(request) && request.params.get("path") === "a.txt",
    "first file patch read",
  );
  patchRequest.respond({ ...summary, file: filePatch("a.txt", "old a", "new a") });
  await fixture.waitForScreen(
    "changes view with the selected file patch",
    (text) => text.includes("a.txt") && text.includes("b.txt") && text.includes("new a"),
  );
  return overview;
}

describe("terminal changes view", () => {
  setDefaultTimeout(15_000);

  test("one refresh is bounded and a failed read isn't presented as No changes", async () => {
    // Arrange: open a room's changes and settle on the first file's patch.
    await using fixture = createFixture();
    await openChanges(fixture);

    // Act: refresh while the selected path still exists; one fresh read carries both summary and patch.
    let mark = fixture.changeRequests().length;
    fixture.app.handleInput("\x12");
    expect(fixture.screen()).toContain("Loading…");
    const refreshed = await fixture.take(
      (request) => isChanges(request) && request.params.get("path") === "a.txt",
      "refresh with the current selected file",
    );
    expect(fixture.changeRequests().length).toBe(mark + 1);
    refreshed.respond({
      base: "abc123",
      diff: { files: [aChanged, bChanged], added: 2, removed: 2 },
      file: filePatch("a.txt", "old a", "fresh a"),
    });
    await fixture.waitForScreen("fresh patch after refresh", (text) => text.includes("fresh a"));
    expect(fixture.changeRequests().length).toBe(mark + 1);

    // Act: refresh after the selected file disappears from the summary. It follows one replacement path,
    // then stops rather than chaining reads.
    mark = fixture.changeRequests().length;
    fixture.app.handleInput("\x12");
    const stale = await fixture.take(
      (request) => isChanges(request) && request.params.get("path") === "a.txt",
      "refresh with a vanished selected file",
    );
    expect(fixture.changeRequests().length).toBe(mark + 1);
    const bOnly: Changes = { base: "abc123", diff: { files: [bChanged], added: 1, removed: 1 } };
    stale.respond(bOnly);

    const followed = await fixture.take(
      (request) => isChanges(request) && request.params.get("path") === "b.txt",
      "one follow-up patch read for the new selection",
    );
    expect(fixture.changeRequests().length).toBe(mark + 2);
    followed.respond({ ...bOnly, file: filePatch("b.txt", "old b", "fresh b") });
    await fixture.waitForScreen(
      "new selected file and patch",
      (text) => text.includes("b.txt") && text.includes("fresh b") && !text.includes("a.txt"),
    );
    expect(fixture.changeRequests().length).toBe(mark + 2);

    // Act: the next refresh fails. The error replaces the view, without claiming there are no changes.
    mark = fixture.changeRequests().length;
    fixture.app.handleInput("\x12");
    const failed = await fixture.take(
      (request) => isChanges(request) && request.params.get("path") === "b.txt",
      "failing refresh read",
    );
    expect(fixture.changeRequests().length).toBe(mark + 1);
    const error = "sandbox read failed: the VM is unavailable";
    failed.fail(error);

    // Assert: the failure is visible, old changed files are gone, and no extra read is started.
    await fixture.waitForScreen("read failure shown", (text) => text.includes(error));
    expect(fixture.screen()).not.toContain("No changes");
    expect(fixture.screen()).not.toContain("b.txt");
    expect(fixture.changeRequests().length).toBe(mark + 1);
  });

  test("an expired selection clears and subsequent refresh doesn't inspect it", async () => {
    // Arrange: a room's changes are open and its changes stream has settled.
    await using fixture = createFixture();
    const overview = await openChanges(fixture);
    const beforeExpiry = fixture.changeRequests().length;

    // Act: the overview reports the room expired and its sandbox gone.
    overview.write(
      board([
        room({
          closedAt: Date.parse("2026-01-02T00:00:00Z"),
          expired: true,
          sandbox: "none",
        }),
      ]),
    );

    // Assert: the stale changes selection clears to the room list, without another changes read.
    await fixture.waitForScreen(
      "expired room selection cleared",
      (text) => text.includes("closed") && !text.includes("a.txt") && !text.includes("Changes"),
    );
    expect(fixture.changeRequests().length).toBe(beforeExpiry);

    // Act: Ctrl+R while the expired room is no longer the selection.
    const readsBeforeRefresh = fixture.tokenReads();
    fixture.app.handleInput("\x12");

    // Assert: no inspection starts and the cleared view stays cleared.
    expect(fixture.tokenReads()).toBe(readsBeforeRefresh);
    expect(fixture.changeRequests().length).toBe(beforeExpiry);
    expect(fixture.screen()).not.toContain("a.txt");
    expect(fixture.screen()).not.toContain("Changes");
    expect(fixture.screen()).toContain("closed");
  });
});
