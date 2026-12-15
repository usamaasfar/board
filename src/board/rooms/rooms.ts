import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  type ConversationId,
  configure,
  defineDoc,
  defineExtension,
  defineTask,
  type Harness,
  LiveDoc,
  ROOT_CONVERSATION_ID,
  type TaskId,
  type ToolExecutionApi,
  type Tx,
} from "@earendil-works/pi-durable";
import { ABORTED, COMPLETED } from "../outcomes.ts";
import { assignSandbox } from "../sandbox/env.ts";
import type { Sandboxes } from "../sandbox/sandboxes.ts";
import type { createTransferTask } from "../sandbox/transfer.ts";
import type { createCloseTask } from "./close.ts";
import { latestAnswer, readExchange } from "./history.ts";
import { input } from "./inputs.ts";
import { findWorker, listWorkers } from "./sessions.ts";

const context = BACKGROUND_CONTEXT;

/** Thirty-two days after it closes, a room is over: its sandbox is removed and it can't open again. */
export const EXPIRES_AFTER = 32 * 24 * 60 * 60 * 1000;

type Room = {
  id: number;
  title: string;
  conversationId: ConversationId;
  state: "open" | "closed" | "expired";
  createdAt: number;
  /** When it last got a message, was closed or opened. */
  activeAt: number;
  closedAt?: number;
  /** The task of its latest close: a message or reopen waits until it's done. */
  closing?: TaskId;
  /** Its manager asked the coding agent for a decision; the coding agent's next message clears it. */
  waiting?: boolean;
};

const Rooms = defineDoc<{ rooms: Room[] }>({
  kind: "board.rooms",
  version: 1,
  scope: "session",
  initial: () => ({ rooms: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** Sends a new room's manager its first message. Created with the room, so it is delivered once, even across a restart. */
const Start = defineTask<{ text: string }, { phase: "send" }, null>({
  name: "board.start",
  version: 1,
  initial: () => ({ phase: "send" }),
  phases: {
    send: async (task, runtime, context) => {
      const manager = await runtime.conversation(runtime.conversationId, context);
      if (!manager) throw new Error(`Manager ${runtime.conversationId} has no conversation.`);
      await manager.submit(input("coding agent", task.input.text, { requestId: `start-${task.id}` }), context);
      await runtime.commit(() => COMPLETED, context);
    },
  },
  abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
});

/** Marks the calling manager's room as waiting for the coding agent's decision. */
export async function requestInput(api: ToolExecutionApi, context: Context): Promise<void> {
  await api.commit(async (tx) => {
    const room = (await tx.doc(Rooms)).rooms.find((known) => known.conversationId === api.conversationId);
    if (!room) throw new Error("This conversation isn't a room's manager.");
    room.waiting = true;
  }, context);
}

export const roomTasks = defineExtension({ name: "board-rooms", tasks: [Start] });

const activity = (working: boolean): "working" | "idle" => (working ? "working" : "idle");

/** Whether a task still has work to do. */
async function underway(tx: Tx, id: TaskId): Promise<boolean> {
  const status = (await tx.task(id))?.state.status;
  return status !== undefined && status !== "completing" && status !== "terminal";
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
    return {
      id: room.id,
      title: room.title,
      state: room.state,
      activity: activity(working),
      workers: workers.map(({ id, working }) => ({ id, activity: activity(working) })),
    } as const;
  }

  /**
   * Opens the room, unless it is over, in one commit with `change`. While a close is under way, waits for it first, so
   * nothing sent after a close is stopped by it.
   */
  async function open(id: number, change: (tx: Tx, room: Room) => Promise<void>): Promise<void> {
    for (;;) {
      const closing = await harness.commit(async (tx) => {
        const room = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
        if (!room) throw new Error(`No room #${id}.`);
        if (room.closing && (await underway(tx, room.closing))) return room.closing;
        if (room.state === "expired") throw new Error(`Room #${id} is over: its sandbox was removed.`);
        await change(tx, room);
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
    await (await manager(await find(id))).abort(context, { background: true });
  }

  return {
    async create({ title, brief }: { title: string; brief: string }): Promise<{ id: number }> {
      return harness.commit(async (tx) => {
        const { rooms } = await tx.doc(Rooms);
        const id = rooms.length + 1;
        const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
        await configure(tx, conversation.id, managerAgent());
        await assignSandbox(tx, conversation.id, id);
        const now = Date.now();
        rooms.push({ id, title, conversationId: conversation.id, state: "open", createdAt: now, activeAt: now });
        await tx.createTask(
          Start,
          { text: brief },
          { ownership: { kind: "conversation" }, conversationId: conversation.id, background: true },
        );
        return { id };
      }, context);
    },

    async list() {
      const doc = await harness.snapshot(Rooms, context);
      return Promise.all((doc?.rooms ?? []).map(summary));
    },

    async read(id: number) {
      const room = await find(id);
      return { ...(await summary(room)), latestAnswer: await latestAnswer(await manager(room), context) };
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

    async rename(id: number, title: string): Promise<void> {
      await find(id);
      await harness.commit(async (tx) => {
        const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
        if (stored) stored.title = title;
      }, context);
    },

    /** Steers the manager's run, or starts one; with `followUp`, waits for the current answer first. Reopens a closed room. */
    async send(id: number, message: string, { followUp = false } = {}): Promise<void> {
      const conversation = await manager(await find(id));
      await open(id, async (tx, room) => {
        await conversation.admit(tx, input("coding agent", message, { whenBusy: followUp ? "followUp" : "steer" }));
        delete room.waiting;
      });
    },

    stop,

    /** Starts a run on the manager's conversation as it is, without a new message. */
    async resume(id: number): Promise<void> {
      await (await manager(await find(id))).submit({ type: "continue" }, context);
    },

    /** Closes the room and, in a task of the Board's own, stops its work and its VM. */
    async close(id: number): Promise<void> {
      const room = await find(id);
      await harness.commit(async (tx) => {
        const stored = (await tx.doc(Rooms)).rooms.find((known) => known.id === id);
        if (stored?.state !== "open") return;
        stored.state = "closed";
        stored.closedAt = stored.activeAt = Date.now();
        stored.closing = await tx.createTask(jobs.close, { room: id, manager: room.conversationId }, BOARD_OWNED);
      }, context);
    },

    async reopen(id: number): Promise<void> {
      await open(id, async () => {});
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

    /** Ends rooms closed for thirty-two days, and removes the sandbox of every ended room. */
    async expire(): Promise<void> {
      const cutoff = Date.now() - EXPIRES_AFTER;
      await harness.commit(async (tx) => {
        for (const room of (await tx.doc(Rooms)).rooms) {
          if (room.state === "closed" && room.closedAt !== undefined && room.closedAt < cutoff) room.state = "expired";
        }
      }, context);
      for (const room of (await harness.snapshot(Rooms, context))?.rooms ?? []) {
        if (room.state === "expired") await jobs.sandboxes.remove(room.id);
      }
    },
  };
}
