import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  configure,
  type ConversationHandle,
  type ConversationId,
  defineDoc,
  defineTask,
  type Harness,
  InboxDoc,
  LiveDoc,
  ROOT_CONVERSATION_ID,
  type RunningTask,
  type TaskGraph,
  type TaskId,
  type TaskRuntime,
  type Tx,
  type WatchHandle,
} from "@earendil-works/pi-durable";
import type { SandboxStatus } from "../../shared/overview.ts";
import { queuedInputs } from "../../shared/transcript.ts";
import { observe } from "../observation.ts";
import { ABORTED, COMPLETED } from "../outcomes.ts";
import { assignSandbox } from "../sandbox/env.ts";
import type { CopyDownloadResult } from "../sandbox/files.ts";
import type { RoomBase, RoomSeed } from "../sandbox/repository.ts";
import type { Sandboxes, UploadFile } from "../sandbox/sandboxes.ts";
import type { createTransferTask } from "../sandbox/transfer.ts";
import type { createCloseTask } from "./close.ts";
import { latestAnswer, readExchange } from "./history.ts";
import { clearPendingInputs, input, PendingInputs } from "./inputs.ts";
import { findWorker, listWorkers } from "./sessions.ts";

const context = BACKGROUND_CONTEXT;

/** Cleanup ends a room once its last close is older than seven days, removing its sandbox. */
export const EXPIRES_AFTER = 7 * 24 * 60 * 60 * 1000;

/** A file's size in a message's `Files (sandbox paths)` block. */
const sizeLabel = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KB`);

type Room = {
  id: number;
  title: string;
  conversationId: ConversationId;
  /** Null for rooms made before the starting commit was pinned. */
  base: RoomBase | null;
  /** Null preserves the original startup and comparison of older rooms. */
  seed: RoomSeed | null;
  state: "open" | "closed" | "expired";
  createdAt: number;
  /** When it last got a message, was closed or opened. */
  activeAt: number;
  closedAt?: number;
  /** The task of its latest close: a message or reopen waits until it's done. */
  closing?: TaskId;
  /** The task bringing the sandbox up and delivering the room's pending inputs. */
  startup?: TaskId;
  /** How many times the room was stopped or closed; a file send that spans one must not admit. */
  stopCount?: number;
  /** The last sandbox startup failure, shown until a later attempt starts. */
  sandboxError?: { message: string; at: number };
};

/** One room's read-only wait observation: pending, or settled with a manager answer or why there is none. */
export type RoomWait =
  | {
      id: number;
      title: string;
      status: "pending";
      pending: "working" | "startup" | "report";
    }
  | {
      id: number;
      title: string;
      status: "settled";
      outcome: "answer";
      answer: string;
    }
  | {
      id: number;
      title: string;
      status: "settled";
      outcome: "closed";
      state: "closed" | "expired";
      answer?: string;
    }
  | {
      id: number;
      title: string;
      status: "settled";
      outcome: "stopped";
      detail?: string;
    }
  | {
      id: number;
      title: string;
      status: "settled";
      outcome: "failed";
      reason: string;
      detail?: string;
    }
  | {
      id: number;
      title: string;
      status: "settled";
      outcome: "sandbox-failed";
      error: string;
    }
  | {
      id: number;
      title: string;
      status: "settled";
      outcome: "no-answer";
    };

const Rooms = defineDoc<{ rooms: Room[] }>({
  kind: "board.rooms",
  version: 5,
  scope: "session",
  initial: () => ({ rooms: [] }),
  migrate: (value, fromVersion) => ({
    rooms: (value.rooms as (Omit<Room, "base"> & { base?: RoomBase | null })[]).map((room) => ({
      ...room,
      base: fromVersion < 2 ? null : (room.base ?? null),
      seed: null,
    })),
  }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** The room's sandbox state from its stored attempt and error and the VM process's physical state. */
export function sandboxStatus(
  room: Pick<Room, "startup" | "sandboxError">,
  physical: "running" | "idle" | "none",
): SandboxStatus {
  if (room.startup !== undefined) return physical === "running" ? "running" : "starting";
  // A recorded failure stands until a later attempt starts, even when an inspection has woken the VM since.
  if (room.sandboxError) return "failed";
  return physical;
}

type StartInput = { room?: number; text?: string };
type StartCheckpoint = { phase: "start" } | { phase: "legacy" } | { phase: "deliver"; round: number };
type StartRuntime = TaskRuntime<StartInput, StartCheckpoint, null, object>;

/**
 * Records a startup failure on the room once: ends the attempt, keeps the error for `view`, `room_read` and
 * `room_wait`, and leaves a v1 brief queued for the next attempt.
 */
async function recordFailure(
  roomId: number,
  brief: string | undefined,
  error: unknown,
  runtime: StartRuntime,
  context: Context,
): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).trim() || "Sandbox startup failed.";
  await runtime.commit(async (tx) => {
    const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === roomId);
    if (stored && (stored.startup === runtime.taskId || stored.startup === undefined)) {
      delete stored.startup;
      stored.sandboxError = { message, at: runtime.now() };
      if (brief) {
        const pending = await tx.doc(PendingInputs, runtime.conversationId);
        const requestId = `start-${runtime.taskId}`;
        if (!pending.items.some((item) => item.requestId === requestId)) {
          pending.items.unshift({ requestId, from: "coding agent", text: brief, whenBusy: "steer" });
        }
      }
    }
    return COMPLETED;
  }, context);
}

/**
 * Ensures the room's sandbox is up before any startup phase admits work, recording the failure on the room once if it
 * cannot start. A resumed phase must check again: the VM may have stopped while the Board was away. A v1 brief that
 * only lives in the task input stays queued for the next start attempt.
 */
async function ensureSandbox(
  sandboxes: Sandboxes,
  roomId: number,
  brief: string | undefined,
  runtime: StartRuntime,
  context: Context,
): Promise<boolean> {
  try {
    await sandboxes.start(roomId, runtime.signal);
    return true;
  } catch (error) {
    if (runtime.signal.aborted) throw error;
    await recordFailure(roomId, brief, error, runtime, context);
    return false;
  }
}

/**
 * Runs one start phase against its room, recording any failure other than an abort as the room's startup failure: a
 * task that faulted would leave `room.startup` set, and no later message could start the room again.
 */
async function startPhase(
  task: RunningTask<StartInput, StartCheckpoint, null>,
  runtime: StartRuntime,
  context: Context,
  brief: string | undefined,
  run: (room: Room) => Promise<void>,
): Promise<void> {
  let room: Room | undefined;
  try {
    room = (await runtime.snapshot(Rooms, context))?.rooms.find((known) =>
      task.input.room === undefined ? known.conversationId === runtime.conversationId : known.id === task.input.room,
    );
    if (!room) throw new Error(`No room for conversation ${runtime.conversationId}.`);
    await run(room);
  } catch (error) {
    if (runtime.signal.aborted || !room) throw error;
    await recordFailure(room.id, brief, error, runtime, context);
  }
}

/**
 * Brings a room's sandbox up before its manager starts work, delivers the inputs waiting for it, and records a startup
 * failure once. Created with the room and whenever an idle room gets a message its sandbox isn't ready for; the Board's
 * manager conversation owns it, so stopping or closing the room reaches it.
 */
export function createStartTask(sandboxes: Sandboxes) {
  return defineTask<StartInput, StartCheckpoint, null>({
    name: "board.start",
    version: 2,
    initial: () => ({ phase: "start" }),
    migrate: (input, _checkpoint, fromVersion) => {
      if (fromVersion === 1) {
        const text = (input as { text?: unknown }).text;
        return { input: typeof text === "string" ? { text } : {}, checkpoint: { phase: "start" } };
      }
      return { input: input as StartInput, checkpoint: { phase: "start" } };
    },
    phases: {
      start: (task, runtime, context) =>
        startPhase(task, runtime, context, task.input.text, async (room) => {
          if (!(await ensureSandbox(sandboxes, room.id, task.input.text, runtime, context))) return;
          const next: StartCheckpoint = task.input.text ? { phase: "legacy" } : { phase: "deliver", round: 0 };
          await runtime.commit(() => ({ status: "running", checkpoint: next }), context);
        }),
      legacy: (task, runtime, context) =>
        startPhase(task, runtime, context, task.input.text, async (room) => {
          if (!(await ensureSandbox(sandboxes, room.id, task.input.text, runtime, context))) return;
          const conversation = await runtime.conversation(runtime.conversationId, context);
          if (!conversation) throw new Error(`Manager ${runtime.conversationId} has no conversation.`);
          await runtime.commit(async (tx) => {
            const pending = await tx.doc(PendingInputs, runtime.conversationId);
            const stored = (await tx.doc(Rooms)).rooms.find((known) => known.conversationId === runtime.conversationId);
            await conversation.admit(
              tx,
              input("coding agent", task.input.text ?? "", { requestId: `start-${runtime.taskId}` }),
            );
            if (pending.items.length === 0) {
              if (stored?.startup === runtime.taskId) {
                delete stored.startup;
                delete stored.sandboxError;
              }
              return COMPLETED;
            }
            return { status: "running", checkpoint: { phase: "deliver", round: 0 } };
          }, context);
        }),
      deliver: (task, runtime, context) =>
        // A v1 brief was already admitted by `legacy`, so a failure here must not queue it again.
        startPhase(task, runtime, context, undefined, async (room) => {
          if (room.startup !== runtime.taskId) {
            await runtime.commit(() => COMPLETED, context);
            return;
          }
          if (!(await ensureSandbox(sandboxes, room.id, undefined, runtime, context))) return;
          const conversation = await runtime.conversation(runtime.conversationId, context);
          if (!conversation) throw new Error(`Manager ${runtime.conversationId} has no conversation.`);
          const round = task.state.checkpoint.round;
          await runtime.commit(async (tx) => {
            const pending = await tx.doc(PendingInputs, runtime.conversationId);
            const stored = (await tx.doc(Rooms)).rooms.find((known) => known.conversationId === runtime.conversationId);
            if (stored && stored.startup !== runtime.taskId) return COMPLETED;
            const next = pending.items[0];
            if (!next) {
              if (stored?.startup === runtime.taskId) {
                delete stored.startup;
                delete stored.sandboxError;
              }
              return COMPLETED;
            }
            await conversation.admit(
              tx,
              input(next.from, next.text, { whenBusy: next.whenBusy, requestId: next.requestId }),
            );
            pending.items.shift();
            if (!pending.items.length) {
              if (stored?.startup === runtime.taskId) {
                delete stored.startup;
                delete stored.sandboxError;
              }
              return COMPLETED;
            }
            return { status: "running", checkpoint: { phase: "deliver", round: round + 1 } };
          }, context);
        }),
    },
    abort: (_task, runtime, context) =>
      runtime.commit(async (tx) => {
        const room = (await tx.doc(Rooms)).rooms.find((known) => known.conversationId === runtime.conversationId);
        if (room?.startup === runtime.taskId) delete room.startup;
        await clearPendingInputs(tx, runtime.conversationId);
        return ABORTED;
      }, context),
  });
}

const activity = (working: boolean): "working" | "idle" => (working ? "working" : "idle");

/** Whether a task still has work to do. */
async function underway(tx: Tx, id: TaskId): Promise<boolean> {
  const status = (await tx.task(id))?.state.status;
  return status !== undefined && status !== "completing" && status !== "terminal";
}

/**
 * Tells a room's manager how a Board task went, inside the caller's commit: admitted to the manager as input while the
 * room is open, and kept queued for the room's next message when the room is closed, closing or over, since a closed
 * room starts no run and no VM. A kept notice is delivered once, by the startup a later message begins.
 */
export async function notifyRoom(
  tx: Tx,
  manager: ConversationId,
  conversation: Pick<ConversationHandle, "admit">,
  notice: { room: number; requestId: string; text: string },
): Promise<void> {
  const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === notice.room);
  if (stored?.state === "open") {
    await conversation.admit(
      tx,
      input("board", notice.text, { whenBusy: "followUp", requestId: notice.requestId, onAbort: "keep" }),
    );
    return;
  }
  const pending = await tx.doc(PendingInputs, manager);
  if (pending.items.some((item) => item.requestId === notice.requestId)) return;
  pending.items.push({ requestId: notice.requestId, from: "board", text: notice.text, whenBusy: "followUp" });
}

/** The Board's own durable tasks: owned by its root conversation, so no room's stop reaches them. */
const BOARD_OWNED = {
  ownership: { kind: "conversation" },
  conversationId: ROOT_CONVERSATION_ID,
  background: true,
} as const;

export function createRooms(
  harness: Harness,
  managerAgent: () => AgentChange,
  jobs: {
    sandboxes: Sandboxes;
    transfer: ReturnType<typeof createTransferTask>;
    close: ReturnType<typeof createCloseTask>;
    start: ReturnType<typeof createStartTask>;
  },
) {
  async function find(id: number): Promise<Room> {
    const room = (await harness.snapshot(Rooms, context))?.rooms.find((known) => known.id === id);
    if (!room) throw new Error(`No room #${id}.`);
    return room;
  }

  async function manager(room: Room) {
    const conversation = await harness.conversation(room.conversationId, context);
    if (!conversation) throw new Error(`Room #${room.id} has no conversation.`);
    return conversation;
  }

  /** A room works while its manager or any of its workers has a run. */
  async function summary(room: Room) {
    const workers = await listWorkers(harness, room.conversationId, context);
    const working =
      workers.some((worker) => worker.working) ||
      (await harness.snapshot(LiveDoc, room.conversationId, context))?.run !== undefined;
    const sandbox = sandboxStatus(room, jobs.sandboxes.state(room.id, room.base === null).sandbox);
    return {
      id: room.id,
      title: room.title,
      state: room.state,
      activity: activity(working),
      sandbox,
      ...(sandbox === "failed" && room.sandboxError && { sandboxError: room.sandboxError.message }),
      workers: workers.map(({ id, working }) => ({ id, activity: activity(working) })),
    } as const;
  }

  /**
   * Opens the room, unless it is over, in one commit with `change`. While a close is under way, waits for it first, so
   * nothing sent after a close is stopped by it.
   */
  async function open(id: number, change?: (tx: Tx, room: Room) => Promise<void>): Promise<void> {
    for (;;) {
      const closing = await harness.commit(async (tx) => {
        const room = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
        if (!room) throw new Error(`No room #${id}.`);
        if (room.closing && (await underway(tx, room.closing))) return room.closing;
        if (room.state === "expired") throw new Error(`Room #${id} is over: its sandbox was removed.`);
        await change?.(tx, room);
        room.state = "open";
        room.activeAt = Date.now();
        delete room.closing;
      }, context);
      if (closing === undefined) return;
      await harness.waitForTask(closing, context);
    }
  }

  /** Stops the room's work: the manager's run and all its workers. The room stays open. */
  async function stop(id: number): Promise<void> {
    const room = await find(id);
    await harness.commit(async (tx) => {
      const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
      if (stored) stored.stopCount = (stored.stopCount ?? 0) + 1;
      await clearPendingInputs(tx, room.conversationId);
    }, context);
    await (await manager(room)).abort(context, { background: true });
  }

  /** The room's stored state, whether its latest close is still underway, and how many stops/closes it had. */
  async function roomState(id: number): Promise<{
    state: Room["state"];
    closing: boolean;
    legacyUnpinned: boolean;
    stopCount: number | undefined;
  }> {
    const room = await find(id);
    const state = { state: room.state, legacyUnpinned: room.base === null, stopCount: room.stopCount };
    if (room.closing === undefined) return { ...state, closing: false };
    const status = (await harness.getTask(room.closing, context))?.state.status;
    return {
      ...state,
      closing: status !== undefined && status !== "completing" && status !== "terminal",
    };
  }

  /** Admits one message through the room's normal send path, checking a file send's stop/close token in its commit. */
  async function sendMessage(
    id: number,
    message: string,
    followUp: boolean,
    guard?: { stopCount: number | undefined },
  ): Promise<void> {
    const room = await find(id);
    const conversation = await manager(room);
    await open(id, async (tx, stored) => {
      if (guard && stored.stopCount !== guard.stopCount) {
        throw new Error(
          stored.state === "closed"
            ? `Room #${stored.id} closed while its files were uploading; nothing was sent.`
            : `Room #${stored.id} was stopped while its files were uploading; nothing was sent.`,
        );
      }
      const pending = await tx.doc(PendingInputs, stored.conversationId);
      const live = await tx.doc(LiveDoc, stored.conversationId);
      // A running manager already has its sandbox, and a running sandbox is ready. Otherwise the message waits for
      // the sandbox to start first, in order with messages already waiting.
      const ready =
        stored.startup === undefined &&
        pending.items.length === 0 &&
        (live.run !== undefined || jobs.sandboxes.state(id).sandbox === "running");
      if (ready) {
        delete stored.sandboxError;
        await conversation.admit(tx, input("coding agent", message, { whenBusy: followUp ? "followUp" : "steer" }));
        return;
      }
      pending.items.push({
        requestId: randomUUID(),
        from: "coding agent",
        text: message,
        whenBusy: followUp ? "followUp" : "steer",
      });
      if (stored.startup === undefined) {
        delete stored.sandboxError;
        stored.startup = await tx.createTask(
          jobs.start,
          { room: id },
          { ownership: { kind: "conversation" }, conversationId: stored.conversationId, background: true },
        );
      }
    });
  }

  /** One room's current wait state, from Board snapshots only: never starts a VM or writes. */
  async function readWaitState(id: number, graph: TaskGraph): Promise<RoomWait> {
    const room = await find(id);
    const sum = await summary(room);
    const reporter = Object.values(graph.tasks).some(
      (task) => task.kind === "board.reporter" && task.conversationId === room.conversationId,
    );
    if (room.state !== "open") {
      const live = await harness.snapshot(LiveDoc, room.conversationId, context);
      const answer = await latestAnswer(await manager(room), context);
      const active = sum.activity === "working" || room.startup !== undefined || sum.sandbox === "starting" || reporter;
      const failure = live?.runFailure;
      const stale =
        failure !== undefined && (answer === null || (failure.first !== undefined && answer.entry < failure.first));
      const holds = answer !== null && answer.text !== "" && !active && !stale;
      return {
        id: room.id,
        title: room.title,
        status: "settled",
        outcome: "closed",
        state: room.state,
        ...(holds && { answer: answer.text }),
      };
    }
    if (sum.sandbox === "failed") {
      const error =
        (room.sandboxError?.message ?? "Sandbox startup failed.").replace(/\s+/g, " ").trim() ||
        "Sandbox startup failed.";
      return { id: room.id, title: room.title, status: "settled", outcome: "sandbox-failed", error };
    }
    if (room.startup !== undefined || sum.sandbox === "starting")
      return { id: room.id, title: room.title, status: "pending", pending: "startup" };
    if (sum.activity === "working") return { id: room.id, title: room.title, status: "pending", pending: "working" };
    if (reporter) return { id: room.id, title: room.title, status: "pending", pending: "report" };

    const live = await harness.snapshot(LiveDoc, room.conversationId, context);
    const answer = await latestAnswer(await manager(room), context);
    const failure = live?.runFailure;
    const failureCurrent =
      failure !== undefined && (answer === null || (failure.first !== undefined && answer.entry < failure.first));
    if (failure && failureCurrent) {
      const detail = typeof failure.detail === "string" ? failure.detail : undefined;
      if (failure.reason === "aborted")
        return { id: room.id, title: room.title, status: "settled", outcome: "stopped", ...(detail && { detail }) };
      return {
        id: room.id,
        title: room.title,
        status: "settled",
        outcome: "failed",
        reason: failure.reason,
        ...(detail && { detail }),
      };
    }
    if (answer?.text)
      return { id: room.id, title: room.title, status: "settled", outcome: "answer", answer: answer.text };
    if (answer) return { id: room.id, title: room.title, status: "settled", outcome: "no-answer" };
    if ((room.stopCount ?? 0) > 0) return { id: room.id, title: room.title, status: "settled", outcome: "stopped" };
    return { id: room.id, title: room.title, status: "settled", outcome: "no-answer" };
  }

  const readWaitStates = (ids: readonly number[], graph: TaskGraph): Promise<RoomWait[]> =>
    Promise.all(ids.map((id) => readWaitState(id, graph)));

  /** Watches Rooms and the task graph before the first read, so no change between setup and read is missed. */
  async function* watchWait(unresolved: ReadonlySet<number>, signal: AbortSignal): AsyncGenerator<RoomWait[]> {
    const roomWatch = await harness.watchDoc(Rooms, context);
    if (!roomWatch) throw new Error("The Board has no rooms document.");
    let graph: Awaited<ReturnType<Harness["watchTaskGraph"]>>;
    try {
      graph = await harness.watchTaskGraph(context);
    } catch (error) {
      await roomWatch.stop();
      throw error;
    }
    yield* observe(
      [roomWatch, graph as WatchHandle<unknown>],
      () => readWaitStates([...unresolved], graph.value),
      signal,
    );
  }

  return {
    async create(
      { title, brief, branch }: { title: string; brief: string; branch?: string },
      signal?: AbortSignal,
    ): Promise<{ id: number }> {
      const { base, seed } = await jobs.sandboxes.prepare(branch, signal);
      try {
        signal?.throwIfAborted();
        return await harness.commit(async (tx) => {
          const { rooms } = await tx.doc(Rooms);
          const id = rooms.length + 1;
          const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
          await configure(tx, conversation.id, managerAgent());
          await assignSandbox(tx, conversation.id, id);
          const pending = await tx.doc(PendingInputs, conversation.id);
          pending.items.push({ requestId: `start-${id}`, from: "coding agent", text: brief, whenBusy: "steer" });
          const now = Date.now();
          const startup = await tx.createTask(
            jobs.start,
            { room: id },
            { ownership: { kind: "conversation" }, conversationId: conversation.id, background: true },
          );
          rooms.push({
            id,
            title,
            conversationId: conversation.id,
            base,
            seed,
            state: "open",
            createdAt: now,
            activeAt: now,
            startup,
          });
          return { id };
        }, context);
      } catch (error) {
        await jobs.sandboxes.discardSeed(seed.id);
        throw error;
      }
    },

    async list() {
      const doc = await harness.snapshot(Rooms, context);
      return Promise.all((doc?.rooms ?? []).map(summary));
    },

    async read(id: number) {
      const room = await find(id);
      return {
        ...(await summary(room)),
        base: room.base,
        comparison: room.seed?.comparison,
        latestAnswer: (await latestAnswer(await manager(room), context))?.text || null,
      };
    },

    /**
     * Waits read-only for all listed rooms to settle or `timeoutMs` to pass. Retains each settled result, returns
     * immediately when all settle, and returns pending rooms when the timeout wins. Aborting releases the watches and
     * changes nothing.
     */
    async wait(ids: number[], timeoutMs: number, signal: AbortSignal): Promise<RoomWait[]> {
      const unique = [...new Set(ids)];
      if (!unique.length) throw new Error("Name at least one room.");
      for (const id of unique) await find(id);
      const cancelled = () => (signal.reason instanceof Error ? signal.reason : new Error("Wait cancelled."));
      if (signal.aborted) throw cancelled();

      const results = new Map<number, RoomWait>();
      const unresolved = new Set(unique);
      const deadline = performance.now() + timeoutMs;
      const controller = new AbortController();
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const startTimer = () => {
        if (timer !== undefined) return;
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          timedOut = true;
          controller.abort();
          return;
        }
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, remaining);
      };
      const cancel = () => controller.abort(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        for await (const views of watchWait(unresolved, controller.signal)) {
          for (const view of views) {
            if (!unresolved.has(view.id)) continue;
            results.set(view.id, view);
            if (view.status === "settled") unresolved.delete(view.id);
          }
          if (!unresolved.size) break;
          startTimer();
        }
      } catch (error) {
        if (!timedOut && !signal.aborted) throw error;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
      }
      if (signal.aborted) throw cancelled();
      if (unresolved.size && !timedOut) throw new Error("Room observation ended before every room settled.");
      return unique.map((id) => {
        const result = results.get(id);
        if (!result) throw new Error(`No room #${id}.`);
        return result;
      });
    },

    /** What to seed the room's clone from, if pinned when the room was created. */
    async pins(id: number): Promise<{ base: RoomBase | null; seed: RoomSeed | null }> {
      const { base, seed } = await find(id);
      return { base, seed };
    },

    /** The exchange of the room's manager, or of one of its workers, newest first, a page at a time. */
    async history(id: number, { worker, ...options }: { worker?: string; limit?: number; page?: string } = {}) {
      const room = await find(id);
      if (worker === undefined) return readExchange(await manager(room), options, context);
      const { conversationId } = await findWorker(harness, room.conversationId, worker, context);
      const conversation = await harness.conversation(conversationId, context);
      if (!conversation) throw new Error(`${worker} has no conversation.`);
      return readExchange(conversation, options, context);
    },

    /**
     * The inputs queued now for the room's manager, or for one of its workers, and what pending manager inputs wait
     * for. Only snapshots: no document is created and no VM starts.
     */
    async queue(id: number, { worker }: { worker?: string } = {}) {
      const room = await find(id);
      const conversationId =
        worker === undefined
          ? room.conversationId
          : (await findWorker(harness, room.conversationId, worker, context)).conversationId;
      const inbox = await harness.snapshot(InboxDoc, conversationId, context);
      const pending = worker === undefined ? await harness.snapshot(PendingInputs, conversationId, context) : undefined;
      const sandbox = sandboxStatus(room, jobs.sandboxes.state(id, room.base === null).sandbox);
      const wait: "startup" | "delivery" | "retry" | "sandbox" =
        room.startup !== undefined
          ? sandbox === "running"
            ? "delivery"
            : "startup"
          : room.sandboxError
            ? "retry"
            : "sandbox";
      return { queued: queuedInputs(inbox, pending?.items), wait };
    },

    async rename(id: number, title: string): Promise<void> {
      await find(id);
      await harness.commit(async (tx) => {
        const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
        if (stored) stored.title = title;
      }, context);
    },

    /** Steers the manager's run, or starts one; with `followUp`, waits for the current answer first. Reopens a closed room. */
    async send(
      id: number,
      message: string,
      { followUp = false, files = [] }: { followUp?: boolean; files?: readonly UploadFile[] } = {},
    ): Promise<string[]> {
      if (!files.length) {
        await sendMessage(id, message, followUp);
        return [];
      }
      const before = await roomState(id);
      const sandbox = jobs.sandboxes.state(id, before.legacyUnpinned).sandbox;
      if (before.state === "expired") throw new Error(`Room #${id} is over: its sandbox was removed.`);
      if (before.state === "closed" && before.closing) throw new Error(`Room #${id} is closing.`);
      if (before.state === "closed" && sandbox === "none")
        throw new Error(`Room #${id} is closed and has no sandbox; reopen it or send a plain message first.`);
      await jobs.sandboxes.start(id);
      const placed = await jobs.sandboxes.upload(id, files);
      const sizes = files.map(({ data }) => sizeLabel(data.length));
      const block = placed.map((path, index) => `- ${path} (${sizes[index] ?? ""})`).join("\n");
      await sendMessage(id, `${message}\n\nFiles (sandbox paths):\n${block}`, followUp, {
        stopCount: before.stopCount,
      });
      return placed;
    },

    stop,

    /** Closes the room and, in a task of the Board's own, stops its work and its VM. */
    async close(id: number): Promise<void> {
      const room = await find(id);
      await harness.commit(async (tx) => {
        const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
        if (stored?.state !== "open") return;
        await clearPendingInputs(tx, stored.conversationId);
        stored.state = "closed";
        stored.closedAt = stored.activeAt = Date.now();
        stored.stopCount = (stored.stopCount ?? 0) + 1;
        // Closing withdraws the work and stops its VM, so an earlier startup failure no longer describes the room.
        delete stored.sandboxError;
        stored.closing = await tx.createTask(jobs.close, { room: id, manager: room.conversationId }, BOARD_OWNED);
      }, context);
    },

    async reopen(id: number): Promise<void> {
      await open(id);
    },

    /** Whether the room's manager or any of its workers has a run under way. */
    async busy(id: number): Promise<boolean> {
      return (await summary(await find(id))).activity === "working";
    },

    /** The rooms document now, then after each change, for the terminal's overview. */
    async watch() {
      // The document exists once something has read it in a commit: a Board with no rooms yet has none.
      await harness.commit((tx) => tx.doc(Rooms), context);
      const watch = await harness.watchDoc(Rooms, context);
      if (!watch) throw new Error("The Board has no rooms document.");
      return watch;
    },

    /** Every room, as stored. */
    async all(): Promise<readonly Room[]> {
      return (await harness.snapshot(Rooms, context))?.rooms ?? [];
    },

    /** A room's manager (`manager`), or one of its workers by its number in the room (`2`), as a conversation. */
    async conversation(id: number, session: "manager" | number) {
      const room = await find(id);
      if (session === "manager") return { conversationId: room.conversationId, worker: "manager" };
      const worker = (await listWorkers(harness, room.conversationId, context)).find(({ id: worker }) =>
        worker.startsWith(`${session}-`),
      );
      if (!worker) throw new Error(`#${id} has no session ${session}.`);
      return { conversationId: worker.conversationId, worker: worker.id };
    },

    /** The room's stored state, whether its latest close is still underway, and how many stops/closes it had. */
    state(id: number) {
      return roomState(id);
    },

    /** The room's changes now from its VM, or one file's patch; starts its VM if idle. */
    async diff(id: number, path?: string, signal?: AbortSignal) {
      await find(id);
      return jobs.sandboxes.changes(id, path, signal);
    },

    /** One file of the room's sandbox as text or an image, read from its VM; starts its VM if idle. */
    async readFile(id: number, path: string, signal?: AbortSignal) {
      await find(id);
      return jobs.sandboxes.read(id, path, signal);
    },

    /** Downloads one file as base64 JSON or lists one directory level of the room's sandbox. */
    async downloadCopy(id: number, path: string, signal?: AbortSignal): Promise<CopyDownloadResult> {
      await find(id);
      return jobs.sandboxes.downloadCopy(id, path, signal);
    },

    /** Merges a repository branch into the room's sandbox. The manager is told how it went. */
    async pull(id: number, branch: string): Promise<void> {
      const room = await find(id);
      await harness.commit(
        (tx) =>
          tx.createTask(
            jobs.transfer,
            { room: id, manager: room.conversationId, direction: "pull", branch },
            BOARD_OWNED,
          ),
        context,
      );
    },

    /** Puts the room's work on a repository branch, `branch`, or the room's own. The manager is told how it went. */
    async push(id: number, branch?: string): Promise<void> {
      const room = await find(id);
      await harness.commit(
        (tx) =>
          tx.createTask(
            jobs.transfer,
            { room: id, manager: room.conversationId, direction: "push", branch },
            BOARD_OWNED,
          ),
        context,
      );
    },

    /** Ends rooms closed for more than seven days, and removes the sandbox of every ended room. */
    async expire(): Promise<void> {
      const cutoff = Date.now() - EXPIRES_AFTER;
      await harness.commit(async (tx) => {
        for (const room of (await tx.doc(Rooms)).rooms) {
          if (room.state === "closed" && room.closedAt !== undefined && room.closedAt < cutoff) room.state = "expired";
        }
      }, context);
      for (const room of (await harness.snapshot(Rooms, context))?.rooms ?? []) {
        if (room.state === "expired") await jobs.sandboxes.remove(room.id, room.seed);
      }
    },
  };
}
