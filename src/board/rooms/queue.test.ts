import { afterEach, describe, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type AssistantMessage,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  type ConversationId,
  configure,
  createRegistry,
  defineDoc,
  defineExtension,
  defineTool,
  Harness,
  LiveDoc,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { mcpHandler } from "../../mcp/server.ts";
import { MessageEntry, type Transcript } from "../../shared/transcript.ts";
import type { Board } from "../board.ts";
import type { Repository } from "../sandbox/repository.ts";
import type { Sandboxes } from "../sandbox/sandboxes.ts";
import { createTransferTask } from "../sandbox/transfer.ts";
import { createCloseTask } from "./close.ts";
import { watchTranscript } from "./history.ts";
import { input } from "./inputs.ts";
import { createRooms, createStartTask } from "./rooms.ts";

// ── fixture ─────────────────────────────────────────────────────────────────

const context = BACKGROUND_CONTEXT;
const base = { branch: "main", commit: "abcdef1234567890abcdef1234567890abcdef12" };

/** Waits until the condition holds, polling briefly, with a failure message and timeout. */
async function until<T>(
  probe: () => T | Promise<T>,
  done: (value: T) => boolean,
  what: string,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await Bun.sleep(5);
  }
}

/** Waits for a promise, rejecting after `timeoutMs` so a broken fixture fails instead of hanging. */
async function waitFor(promise: Promise<void>, what: string, timeoutMs = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}.`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A faux response held until `release()`, recording when the model request reached it. */
function gatedResponse(message: AssistantMessage) {
  const called = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  return {
    called: called.promise,
    factory: async () => {
      called.resolve();
      await gate.promise;
      return message;
    },
    release: () => gate.resolve(),
  };
}

/** A fake sandbox whose start can be held, and whose physical state we control. */
class FakeSandboxes {
  sandbox: "running" | "idle" | "none" = "none";
  calls = 0;
  private hold = false;
  private failure: string | undefined;
  private readonly gate = Promise.withResolvers<void>();

  holdStart(): void {
    this.hold = true;
  }

  markRunning(): void {
    this.sandbox = "running";
  }

  failStart(message: string): void {
    this.failure = message;
  }

  releaseStart(): void {
    this.hold = false;
    this.sandbox = "running";
    this.gate.resolve();
  }

  async start(_room: number, signal?: AbortSignal) {
    this.calls++;
    if (this.failure) throw new Error(this.failure);
    if (this.hold) {
      if (signal?.aborted) throw signal.reason;
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal?.reason instanceof Error ? signal.reason : new Error("Aborted."));
        signal?.addEventListener("abort", abort, { once: true });
        this.gate.promise.then(() => {
          signal?.removeEventListener("abort", abort);
          resolve();
        }, reject);
      });
    }
    this.sandbox = "running";
    return {};
  }

  state() {
    return { sandbox: this.sandbox };
  }

  async remove() {}
  async changes() {
    throw new Error("Unexpected sandbox changes read.");
  }
  async stop() {}
  async pull() {
    throw new Error("Unexpected sandbox pull.");
  }
  async push() {
    throw new Error("Unexpected sandbox push.");
  }
}

const probeTool = defineTool({
  name: "queue_probe",
  description: "Does nothing; lets a test stop at a tool round boundary.",
  parameters: obj({}),
  execute: async () => ({ output: [{ type: "text", text: "ok" }] }),
});

const probeExtension = defineExtension({ name: "queue-test-tools", tools: [probeTool] });

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

async function makeFixture({ holdStart = false } = {}) {
  const sandbox = new FakeSandboxes();
  if (holdStart) sandbox.holdStart();
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const start = createStartTask(sandbox as unknown as Sandboxes);
  const closeTask = createCloseTask(sandbox as unknown as Sandboxes);
  const transfer = createTransferTask(sandbox as unknown as Sandboxes);
  const registry = createRegistry();
  registry.install(probeExtension);
  registry.install(defineExtension({ name: "board-rooms", tasks: [start] }));
  registry.install(defineExtension({ name: "board-jobs", tasks: [transfer, closeTask] }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  await harness.root(context);
  harness.resume();
  const repository = { defaultBase: async () => base } as unknown as Repository;
  const rooms = createRooms(
    harness,
    repository,
    () => ({ model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" }),
    { sandboxes: sandbox as unknown as Sandboxes, transfer, close: closeTask, start },
  );
  return {
    harness,
    rooms,
    sandbox,
    faux,
    close: () => harness.close(context),
  };
}

/** Starts following a manager transcript and remembers its newest value. */
function followManager(harness: Fixture["harness"], conversationId: ConversationId) {
  const controller = new AbortController();
  let latest: Transcript | undefined;
  const loop = (async () => {
    for await (const value of watchTranscript(harness, conversationId, "manager", controller.signal, {
      pending: true,
    })) {
      latest = value;
    }
  })();
  return {
    get latest() {
      return latest;
    },
    async stop() {
      controller.abort();
      await loop.catch(() => {});
    },
  };
}

const managerConversation = async (fixture: Fixture, room: number) =>
  (await fixture.rooms.conversation(room, "manager")).conversationId;

/** The raw user-message texts of input entries, in entry order. */
function inputTexts(entries: Transcript["view"]["entries"]): string[] {
  return entries.flatMap((entry) => {
    if (entry.kind !== MessageEntry.kind) return [];
    const content = entry.model?.[0]?.content;
    if (typeof content === "string") return [content];
    return (content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : []));
  });
}

/** Calls `room_read` through the real public MCP handler and returns its text. */
async function roomRead(handler: ReturnType<typeof mcpHandler>, args: Record<string, unknown>): Promise<string> {
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "room_read", arguments: args },
      }),
    }),
  );
  expect(response.status).toBe(200);
  const body = await response.text();
  const data = body.split("\n").find((line) => line.startsWith("data: "));
  const message = JSON.parse(data ? data.slice("data: ".length) : body) as {
    result?: { content?: { type: string; text?: string }[]; isError?: boolean };
    error?: unknown;
  };
  expect(message.error).toBeUndefined();
  expect(message.result?.isError).toBe(false);
  return (message.result?.content ?? []).map(({ text }) => text ?? "").join("");
}

// ── tests ───────────────────────────────────────────────────────────────────

describe("queued inputs", () => {
  let fixture: Fixture | undefined;

  afterEach(async () => {
    await fixture?.close();
    fixture = undefined;
  });

  test("startup prompt queues a brief until the sandbox is ready, then delivers it once", async () => {
    fixture = await makeFixture({ holdStart: true });
    const { rooms, sandbox, faux, harness } = fixture;
    const brief = "Investigate the cold start.";
    const { id } = await rooms.create({ title: "Startup queue", brief });
    await until(
      () => sandbox.calls,
      (calls) => calls > 0,
      "sandbox.start to be called while held",
    );

    expect(await rooms.queue(id)).toEqual({
      queued: [{ from: "coding agent", text: brief, mode: "steer", waiting: "sandbox" }],
      wait: "startup",
    });
    sandbox.markRunning();
    expect(await rooms.queue(id)).toEqual({
      queued: [{ from: "coding agent", text: brief, mode: "steer", waiting: "sandbox" }],
      wait: "delivery",
    });
    const handler = mcpHandler(() => ({ rooms }) as unknown as Board);
    const mcpRead = await roomRead(handler, { room: id });
    expect(mcpRead).toContain("sandbox running");
    expect(mcpRead).toContain(`[steer] coding agent: ${brief} (sandbox running; waiting to be delivered)`);
    const conversationId = await managerConversation(fixture, id);
    const transcript = followManager(harness, conversationId);
    try {
      const watched = await until(
        () => transcript.latest,
        (value) => value !== undefined && value.queued.length > 0,
        "the startup queued input in the transcript",
      );
      expect(watched?.queued).toEqual([{ from: "coding agent", text: brief, mode: "steer", waiting: "sandbox" }]);
      expect(watched?.view.entries.some((entry) => entry.kind === MessageEntry.kind)).toBe(false);
      expect(watched?.view.entries.some((entry) => entry.model?.some((message) => message.role === "user"))).toBe(
        false,
      );
      const live = watched?.view.docs["pi.live"] as { run?: unknown } | undefined;
      expect(live?.run).toBeUndefined();
      expect((await rooms.history(id, { limit: 10 })).messages).toEqual([]);

      faux.setResponses([fauxAssistantMessage("The brief is handled.")]);
      sandbox.releaseStart();

      const delivered = await until(
        () => transcript.latest,
        (value) =>
          value !== undefined &&
          value.queued.length === 0 &&
          value.view.entries.some((entry) => entry.kind === MessageEntry.kind),
        "the brief to be delivered into the transcript",
      );
      expect(delivered?.queued).toEqual([]);
      await until(
        () => rooms.busy(id),
        (busy) => !busy,
        "the manager run to finish",
      );

      const history = await rooms.history(id, { limit: 20 });
      expect(history.messages.map(({ from, text }) => ({ from, text }))).toEqual([
        { from: "manager", text: "The brief is handled." },
        { from: "input", text: brief },
      ]);
      expect(history.messages.filter(({ text }) => text === brief)).toHaveLength(1);
      const queued = await rooms.queue(id);
      expect(queued.queued).toEqual([]);
      const stored = (await rooms.all()).find((room) => room.id === id);
      expect(stored?.startup).toBeUndefined();
      expect(stored?.sandboxError).toBeUndefined();
      expect((await rooms.read(id)).sandbox).toBe("running");
    } finally {
      await transcript.stop();
    }
  });

  test("failed sandbox startup keeps the brief queued for retry", async () => {
    fixture = await makeFixture();
    const { rooms, sandbox, harness } = fixture;
    sandbox.failStart("VM exploded");
    const brief = "Wait for the fix.";
    const { id } = await rooms.create({ title: "Retry queue", brief });
    const stored = await until(
      async () => (await rooms.all()).find((room) => room.id === id),
      (room) => room?.sandboxError !== undefined,
      "the sandbox failure to be recorded",
    );
    expect(stored?.startup).toBeUndefined();
    expect(stored?.sandboxError?.message).toBe("VM exploded");
    expect(await rooms.queue(id)).toEqual({
      queued: [{ from: "coding agent", text: brief, mode: "steer", waiting: "sandbox" }],
      wait: "retry",
    });
    const conversationId = await managerConversation(fixture, id);
    const transcript = followManager(harness, conversationId);
    try {
      const watched = await until(
        () => transcript.latest,
        (value) => value !== undefined && value.queued.length > 0,
        "the queued brief after startup failure",
      );
      expect(watched?.queued).toEqual([{ from: "coding agent", text: brief, mode: "steer", waiting: "sandbox" }]);
      expect(watched?.view.entries.some((entry) => entry.kind === MessageEntry.kind)).toBe(false);
      expect(watched?.view.entries.some((entry) => entry.model?.some((message) => message.role === "user"))).toBe(
        false,
      );
      expect((watched?.view.docs["pi.live"] as { run?: unknown } | undefined)?.run).toBeUndefined();
      expect((await rooms.history(id, { limit: 10 })).messages).toEqual([]);
      const handler = mcpHandler(() => ({ rooms }) as unknown as Board);
      const read = await roomRead(handler, { room: id });
      expect(read).toContain("sandbox failed: VM exploded");
      expect(read).toContain(`[steer] coding agent: ${brief} (waiting for sandbox retry)`);
      expect(read).toContain("No answer yet.");
    } finally {
      await transcript.stop();
    }
  });

  test("a follow-up stays queued when a later steer is delivered, then arrives once and history pages", async () => {
    fixture = await makeFixture();
    const { rooms, faux, harness } = fixture;
    const brief = "Start the work.";
    const first = gatedResponse(fauxAssistantMessage([fauxToolCall("queue_probe", {})], { stopReason: "toolUse" }));
    const afterSteer = gatedResponse(fauxAssistantMessage("Answer after steer."));
    const afterFollowUp = gatedResponse(fauxAssistantMessage("Final answer to A."));
    faux.setResponses([first.factory, afterSteer.factory, afterFollowUp.factory]);

    const { id } = await rooms.create({ title: "Follow-up queue", brief });
    await waitFor(first.called, "the first model request");
    await until(() => rooms.busy(id), Boolean, "the manager run to start");
    await rooms.send(id, "Follow-up A", { followUp: true });
    await rooms.send(id, "Steer B");
    expect((await rooms.queue(id)).queued).toEqual([
      { from: "coding agent", text: "Follow-up A", mode: "followUp" },
      { from: "coding agent", text: "Steer B", mode: "steer" },
    ]);

    const conversationId = await managerConversation(fixture, id);
    const transcript = followManager(harness, conversationId);
    try {
      first.release();
      await waitFor(afterSteer.called, "the model request after the tool round");
      const watched = await until(
        () => transcript.latest,
        (value) =>
          value !== undefined &&
          value.queued.length === 1 &&
          inputTexts(value.view.entries).some((text) => text.includes("Steer B")),
        "the transcript to show steer B and queued follow-up A",
      );
      expect(watched?.queued).toEqual([{ from: "coding agent", text: "Follow-up A", mode: "followUp" }]);
      expect((await rooms.queue(id)).queued).toEqual([{ from: "coding agent", text: "Follow-up A", mode: "followUp" }]);

      const viewTexts = inputTexts(watched?.view.entries ?? []);
      expect(viewTexts.filter((text) => text.includes("Steer B"))).toHaveLength(1);
      expect(viewTexts.some((text) => text.includes("Follow-up A"))).toBe(false);
      const history = await rooms.history(id, { limit: 50 });
      expect(history.messages.map(({ text }) => text)).toEqual(["Steer B", brief]);

      const conversation = await harness.conversation(conversationId, context);
      if (!conversation) throw new Error("Manager conversation is missing.");
      const entries = await conversation.entries({}, 100, undefined, context);
      const rawTexts = inputTexts(entries.items);
      expect(rawTexts.filter((text) => text.includes("Steer B"))).toHaveLength(1);
      expect(rawTexts.some((text) => text.includes("Follow-up A"))).toBe(false);

      afterSteer.release();
      await waitFor(afterFollowUp.called, "the model request for follow-up A");
      const delivered = await until(
        () => rooms.history(id, { limit: 50 }),
        (page) => page.messages.some(({ text }) => text === "Follow-up A"),
        "follow-up A to be placed",
      );
      expect(delivered.messages.map(({ from, text }) => ({ from, text }))).toEqual([
        { from: "input", text: "Follow-up A" },
        { from: "manager", text: "Answer after steer." },
        { from: "input", text: "Steer B" },
        { from: "input", text: brief },
      ]);
      expect((await rooms.queue(id)).queued).toEqual([]);
      const placed = await until(
        () => transcript.latest,
        (value) =>
          value !== undefined &&
          value.queued.length === 0 &&
          inputTexts(value.view.entries).some((text) => text.includes("Follow-up A")),
        "the transcript to show placed follow-up A",
      );
      expect(placed?.queued).toEqual([]);

      afterFollowUp.release();
      await until(
        () => rooms.busy(id),
        (busy) => !busy,
        "the final run to settle",
      );
      const live = await harness.snapshot(LiveDoc, conversationId, context);
      expect(live?.run).toBeUndefined();
      expect(live?.runFailure).toBeUndefined();
      const full = await rooms.history(id, { limit: 20 });
      expect(full.next).toBeUndefined();
      expect(full.messages.map(({ from, text }) => ({ from, text }))).toEqual([
        { from: "manager", text: "Final answer to A." },
        { from: "input", text: "Follow-up A" },
        { from: "manager", text: "Answer after steer." },
        { from: "input", text: "Steer B" },
        { from: "input", text: brief },
      ]);
      expect((await rooms.read(id)).latestAnswer).toBe("Final answer to A.");

      const all = [];
      let page: string | undefined;
      let pages = 0;
      do {
        const result = await rooms.history(id, { limit: 2, ...(page !== undefined && { page }) });
        all.push(...result.messages);
        page = result.next;
        pages++;
      } while (page !== undefined && pages < 50);
      expect(pages).toBeGreaterThan(1);
      expect(all).toEqual(full.messages);
    } finally {
      await transcript.stop();
    }
  });

  test("MCP room_read shows current queues, mixed modes and leaves paged history without a queue", async () => {
    fixture = await makeFixture({ holdStart: true });
    const { rooms, sandbox, faux } = fixture;
    const brief = "Startup brief.";
    const { id } = await rooms.create({ title: "MCP queue", brief });
    await until(
      () => sandbox.calls,
      (calls) => calls > 0,
      "sandbox.start while held",
    );
    const handler = mcpHandler(() => ({ rooms }) as unknown as Board);

    expect(await roomRead(handler, { room: id })).toBe(
      [
        "#1  MCP queue  (open, idle)  sandbox starting",
        "base abcdef1 (main)",
        "Queue:",
        `  [steer] coding agent: ${brief} (waiting for sandbox startup)`,
        "",
        "No answer yet.",
      ].join("\n"),
    );
    expect(await roomRead(handler, { room: id, limit: 5 })).toBe(
      `Queue:\n  [steer] coding agent: ${brief} (waiting for sandbox startup)\n\nNothing yet.`,
    );

    const second = gatedResponse(fauxAssistantMessage("Second answer."));
    faux.setResponses([fauxAssistantMessage("First answer."), second.factory, fauxAssistantMessage("Final answer.")]);
    sandbox.releaseStart();
    await until(
      () => rooms.read(id),
      (room) => room.latestAnswer === "First answer." && room.activity === "idle",
      "the first answer",
    );
    await rooms.send(id, "Second brief");
    await waitFor(second.called, "the second model request");
    await rooms.send(id, "Follow-up A", { followUp: true });
    await rooms.send(id, "Steer B");

    const current = await roomRead(handler, { room: id });
    expect(current).toContain(
      [
        "Queue:",
        "  [followUp] coding agent: Follow-up A",
        "  [steer] coding agent: Steer B",
        "Note: queued in listed order; mixed steer/follow-up delivery order can differ.",
      ].join("\n"),
    );
    expect(current).toContain("base abcdef1 (main)\nQueue:");
    expect(current).toContain("\n\nFirst answer.");

    const currentExchange = await roomRead(handler, { room: id, limit: 1 });
    expect(currentExchange).toContain(
      [
        "Queue:",
        "  [followUp] coding agent: Follow-up A",
        "  [steer] coding agent: Steer B",
        "Note: queued in listed order; mixed steer/follow-up delivery order can differ.",
        "",
        "input: Second brief",
        "",
        "Earlier: page ",
      ].join("\n"),
    );
    const cursor = /Earlier: page (.+)$/.exec(currentExchange)?.[1];
    expect(cursor).toBeDefined();
    const historical = await roomRead(handler, { room: id, limit: 1, page: cursor });
    expect(historical).not.toContain("Queue:");
    expect(historical).not.toContain("Note:");
    expect(historical).not.toContain("Follow-up A");
    expect(historical).not.toContain("Steer B");
    expect(historical).toContain("manager: First answer.");

    second.release();
    await until(
      () => rooms.busy(id),
      (busy) => !busy,
      "the manager to settle",
    );
    expect((await rooms.queue(id)).queued).toEqual([]);
    expect((await rooms.read(id)).latestAnswer).toBe("Final answer.");
    const finalHistory = await rooms.history(id, { limit: 20 });
    expect(finalHistory.messages.filter(({ text }) => text === "Follow-up A")).toHaveLength(1);
    expect(finalHistory.messages.filter(({ text }) => text === "Steer B")).toHaveLength(1);
  });

  test("MCP room_read shows a named worker's queue", async () => {
    fixture = await makeFixture();
    const { rooms, faux, harness } = fixture;
    faux.setResponses([fauxAssistantMessage("Manager ready.")]);
    const { id } = await rooms.create({ title: "Worker queue", brief: "Manager brief." });
    await until(
      () => rooms.read(id),
      (room) => room.latestAnswer === "Manager ready." && room.activity === "idle",
      "the manager to be ready",
    );
    const managerId = await managerConversation(fixture, id);
    // List a worker on the manager's Workers document, so room_read can select its queue without a manager tool run.
    const WorkersDoc = defineDoc<{ workers: { id: string; conversationId: ConversationId }[] }>({
      kind: "board.workers",
      version: 1,
      scope: "conversation",
      history: "latest",
      fork: "initial",
      initial: () => ({ workers: [] }),
      checkpointWhen: () => false,
    });
    const workerGate = gatedResponse(fauxAssistantMessage("Worker done."));
    let workerId!: ConversationId;
    await harness.commit(async (tx) => {
      const worker = await tx.createConversation({ ownership: { kind: "ownerless" } });
      await configure(tx, worker.id, { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
      (await tx.doc(WorkersDoc, managerId)).workers.push({ id: "1-coder", conversationId: worker.id });
      workerId = worker.id;
    }, context);
    faux.setResponses([workerGate.factory, fauxAssistantMessage("Follow-up done.")]);
    const worker = await harness.conversation(workerId, context);
    if (!worker) throw new Error("Worker conversation is missing.");
    await worker.submit(input("coding agent", "Worker work"), context);
    await waitFor(workerGate.called, "the worker model request");
    await worker.submit(input("coding agent", "Worker follow-up", { whenBusy: "followUp" }), context);
    await until(
      () => rooms.queue(id, { worker: "1-coder" }),
      (queue) => queue.queued.length === 1,
      "the worker queue",
    );
    const handler = mcpHandler(() => ({ rooms }) as unknown as Board);
    const managerRead = await roomRead(handler, { room: id });
    expect(managerRead).not.toContain("Worker follow-up");
    expect(managerRead).not.toContain("Queue:");
    expect(await roomRead(handler, { room: id, worker: "1-coder" })).toBe(
      "Queue:\n  [followUp] coding agent: Worker follow-up\n\ninput: Worker work",
    );
    workerGate.release();
    await until(
      async () => (await harness.snapshot(LiveDoc, workerId, context))?.run,
      (run) => run === undefined,
      "the worker run to settle",
    );
  });
});
