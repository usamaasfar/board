import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ConversationBusy, type Harness, ROOT_CONVERSATION_ID, type Tx } from "@earendil-works/pi-durable";
import type { Config } from "../../config/config.ts";
import type { SessionKey } from "../../shared/overview.ts";
import { MANAGER } from "../extensions/manager.ts";
import { taskGraph } from "../observation.ts";
import { working } from "../overview.ts";
import { git } from "../sandbox/git.ts";
import type { Operation, sandboxOperation } from "../sandbox/operations.ts";
import { expired } from "../sandbox/sandboxes.ts";
import {
  BoardError,
  copy,
  findRoom,
  findWho,
  openConversation,
  type Room,
  readState,
  roomConversations,
  type State,
  StateDoc,
  type Who,
} from "../state.ts";
import { type Fit, labelled, newRequestId } from "./images.ts";
import { input, inputContent, notice, reopenNote } from "./inputs.ts";
import { workerConversation } from "./sessions.ts";

const context = BACKGROUND_CONTEXT;

/** How long `sandbox_pull` and `sandbox_push` wait for their result before answering that it's under way. */
const TRANSFER_WAIT_MS = 10_000;
/** How long `room_stop` waits for the room's work to stop before answering that it's stopping. */
const STOP_WAIT_MS = 10_000;
/** How long `room_continue` waits to tell a conversation that has nothing to answer from one that continues. */
const CONTINUE_WAIT_MS = 1_000;

/** What the manager reads when the coding agent stops its room. */
const STOPPED =
  "The coding agent stopped this room's work: your run, your sessions' runs and their pending answers. Nothing failed; wait for its next message.";

/**
 * The rooms of a Board: each a manager's durable conversation with the coding agent, open or closed. Every change is
 * committed before it's acknowledged; work that takes longer (a Git transfer, a close's cleanup) is a durable task of
 * the Board's own conversation, outside every room's abort.
 */
export class Rooms {
  constructor(
    private readonly harness: Harness,
    private readonly config: () => Config,
    private readonly fit: Fit,
    private readonly operation: ReturnType<typeof sandboxOperation>,
  ) {}

  async get(id: number): Promise<Room> {
    return findRoom(await readState(this.harness), id);
  }

  async who(id: number, key: SessionKey): Promise<Who> {
    return findWho(await readState(this.harness), id, key);
  }

  /**
   * Opens a room with its manager, whose first input is `text`, from the coding agent. The room and the manager's
   * conversation are one commit, the message's admission the next, since Pi admits only into a conversation that
   * exists: `recover` admits a first message a stop left between them.
   */
  async create(text: string, images: ImageContent[], title?: string): Promise<{ id: number; notes: string[] }> {
    const { cwd, manager, name } = this.config();
    const base = await git(cwd, "rev-parse", "HEAD").catch(() => {
      throw new BoardError(`The repo at ${cwd} has no commits yet: a room's branch starts from one.`);
    });
    const requestId = newRequestId();
    const fitted = await this.fit(images, manager.model);
    const content = inputContent("coding agent", text, labelled(requestId, fitted.images));
    const now = Date.now();
    const id = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const conversation = await workerConversation(tx, manager, [MANAGER], { kind: "ownerless" });
      const id = ++state.last.room;
      state.rooms.push({
        id,
        title: title ?? (text.split("\n")[0]?.trim().slice(0, 80) || "Untitled"),
        conversation,
        base: base.trim(),
        branch: `board/${name}/room-${id}`,
        createdAt: now,
        activeAt: now,
        first: { requestId, content },
      });
      return id;
    }, context);
    await this.admitFirst(id);
    return { id, notes: fitted.notes };
  }

  /**
   * Admits the first message of every room a stop left without it. Runs once every extension is installed: admitting
   * starts scheduling.
   */
  async recover(): Promise<void> {
    for (const room of (await readState(this.harness)).rooms) if (room.first) await this.admitFirst(room.id);
  }

  /** Admits a room's first message, once: the admission and forgetting it are one commit. */
  private async admitFirst(id: number): Promise<void> {
    const manager = await openConversation(this.harness, (await this.get(id)).conversation);
    await this.harness.commit(async (tx) => {
      const room = findRoom(await tx.doc(StateDoc), id);
      if (!room.first) return;
      const { requestId, content } = copy(room.first);
      await manager.admit(tx, input("coding agent", content, requestId));
      delete room.first;
    }, context);
  }

  /**
   * Gives the coding agent's message to the room's manager: it steers the run under way, or, with `followUp`, waits
   * for its answer; an idle manager starts a run. A closed room opens again with it, in the same commit; a room still
   * closing keeps it until its close ends, then opens again with it.
   */
  async send(id: number, text: string, images: ImageContent[], followUp: boolean) {
    const room = this.open(await this.get(id));
    const requestId = newRequestId();
    const fitted = await this.fit(images, this.config().manager.model);
    const manager = await openConversation(this.harness, room.conversation);
    const busy = working(await taskGraph(this.harness)).has(room.conversation);
    const closing = await this.closing(room);
    const sent = await this.harness.commit(async (tx) => {
      const found = findRoom(await tx.doc(StateDoc), id);
      const images = labelled(requestId, fitted.images);
      if (found.closing && closing) {
        found.closing.reopen = true;
        found.closing.messages.push({ requestId, content: inputContent("coding agent", text, images) });
        return "closing" as const;
      }
      const reopened = found.closedAt !== undefined;
      const content = inputContent("coding agent", reopened ? `${reopenNote(found)}\n\n${text}` : text, images);
      await manager.admit(tx, input("coding agent", content, requestId, { whenBusy: followUp ? "followUp" : "steer" }));
      delete found.closing;
      delete found.closedAt;
      delete found.waiting;
      found.activeAt = Date.now();
      return reopened ? ("reopened" as const) : busy ? ("working" as const) : ("idle" as const);
    }, context);
    return { sent, notes: fitted.notes };
  }

  /**
   * Returns a closed room to the open list, without a message, a run or a sandbox; a room still closing returns when
   * its close ends. False when it's open.
   */
  async reopen(id: number): Promise<"reopened" | "closing" | false> {
    const room = this.open(await this.get(id));
    const manager = await openConversation(this.harness, room.conversation);
    const closing = await this.closing(room);
    return this.harness.commit(async (tx) => {
      const room = findRoom(await tx.doc(StateDoc), id);
      if (room.closing && closing) {
        room.closing.reopen = true;
        return "closing" as const;
      }
      if (room.closedAt === undefined) return false;
      // The manager reads it with the next message.
      await manager.admit(tx, notice(reopenNote(room)));
      delete room.closing;
      delete room.closedAt;
      return "reopened" as const;
    }, context);
  }

  /** Marks the room as waiting for the coding agent's decision, until its next message. */
  async requestInput(id: number): Promise<void> {
    await this.harness.commit(async (tx) => {
      findRoom(await tx.doc(StateDoc), id).waiting = true;
    }, context);
  }

  async rename(id: number, title: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      findRoom(await tx.doc(StateDoc), id).title = title;
    }, context);
  }

  /**
   * Closes a room: it leaves the open lists at once, and a durable task, started in the same commit, stops its manager,
   * sessions and VM, then says so in the room's history. Its sandbox stays for 32 days. False when it's closed.
   */
  async close(id: number): Promise<boolean> {
    return this.harness.commit(async (tx) => {
      const room = findRoom(await tx.doc(StateDoc), id);
      if (room.closedAt !== undefined) return false;
      room.closedAt = Date.now();
      delete room.waiting;
      room.closing = { task: await this.start(tx, { room: id, op: "close" }), reopen: false, messages: [] };
      return true;
    }, context);
  }

  /**
   * Starts a Git transfer in a durable task, and waits a little for it: its result when it finishes in time, else
   * undefined. A terminal failure or abort is an error; the operation reports in the room's history.
   */
  async transfer(id: number, op: "pull" | "push", branch: string): Promise<string | undefined> {
    const room = await this.get(id);
    if (op === "pull" && room.closedAt !== undefined)
      throw new BoardError(`#${id} is closed. room_reopen it first: a pull merges into its sandbox.`);
    const task = await this.harness.commit((tx) => this.start(tx, { room: id, op, branch }), context);
    const settled = await within(TRANSFER_WAIT_MS, (wait) => this.harness.waitForTask(task, wait));
    if (!settled) return undefined;
    const { outcome } = settled.state;
    if (outcome.status === "completed") return outcome.result;
    if (outcome.status === "failed") throw new BoardError(outcome.error.message);
    throw new BoardError(
      `sandbox_${op} ${branch} ${outcome.status}${outcome.error ? `: ${outcome.error.message}` : "."}`,
    );
  }

  /**
   * Stops the room's work: its manager's run, its sessions' runs and the reporters between them, in one native abort
   * of the manager's ownership tree, which holds them all. The room stays open, with its history, branch and sandbox;
   * the next message starts fresh work. The abort is committed before it's awaited, so a restart finishes it; this
   * waits a little and says whether it's done. Undefined when nothing ran.
   */
  async stop(id: number): Promise<"stopped" | "stopping" | undefined> {
    const state = await readState(this.harness);
    const room = findRoom(state, id);
    if (room.closedAt !== undefined) throw new BoardError(`#${id} is closed: nothing runs in it.`);
    if (!(await this.busy(state, room))) return undefined;
    // In the manager's history first, so it knows why its tools and sessions ended.
    const manager = await openConversation(this.harness, room.conversation);
    await this.harness.commit((tx) => manager.admit(tx, notice(STOPPED)), context);
    const aborted = manager.abort(context, { background: true });
    return (await within(STOP_WAIT_MS, (wait) => awaitWithContext(aborted, wait).then(() => true)))
      ? "stopped"
      : "stopping";
  }

  /**
   * Continues the manager's conversation as it is, without a new message: Pi's native continue, for a run that ended
   * without an answer (an error, a stop, a restart). Returns once it's admitted; when the conversation has nothing to
   * answer, that's settled at once and said.
   */
  async continue(id: number): Promise<"continuing" | "answered"> {
    const room = await this.get(id);
    if (room.closedAt !== undefined) throw new BoardError(`#${id} is closed. room_reopen it first.`);
    const manager = await openConversation(this.harness, room.conversation);
    await this.harness.commit(async (tx) => {
      findRoom(await tx.doc(StateDoc), id).activeAt = Date.now();
    }, context);
    const submission = await manager.submit({ type: "continue" }, context).catch((error) => {
      if (error instanceof ConversationBusy) throw new BoardError(`#${id}'s manager is working: nothing to continue.`);
      throw error;
    });
    const settled = await within(CONTINUE_WAIT_MS, (wait) => submission.wait(wait));
    return settled?.status === "unanswered" && settled.reason === "nothing_to_answer" ? "answered" : "continuing";
  }

  /** `room`, unless it was closed 32 days ago: its sandbox is gone, and work goes on in a new room. */
  private open(room: Room): Room {
    if (expired(room))
      throw new BoardError(
        `#${room.id} was closed for 32 days and its sandbox removed: it can't open again. Open a new room.`,
      );
    return room;
  }

  /**
   * Whether the room's close is under way. Read before the commit that relies on it: a close that ends meanwhile
   * clears the room's `closing` in that same commit, so only a close that faulted leaves it set and not live.
   */
  private async closing(room: Room): Promise<boolean> {
    if (!room.closing) return false;
    const task = await this.harness.getTask(room.closing.task, context);
    return task !== undefined && task.state.status !== "terminal";
  }

  /** Whether anything runs in the room: its manager, a session, or a reporter between them. */
  private async busy(state: Readonly<State>, room: Room): Promise<boolean> {
    const inRoom = new Set(roomConversations(state, room));
    const graph = await taskGraph(this.harness);
    return Object.values(graph.tasks).some((task) => inRoom.has(task.conversationId));
  }

  /** A sandbox operation, as a background task of the Board's own conversation: no room's abort reaches it. */
  private start(tx: Tx, operation: Operation) {
    return tx.createTask(this.operation, operation, {
      ownership: { kind: "conversation" },
      conversationId: ROOT_CONVERSATION_ID,
      background: true,
    });
  }
}

/** `wait(context)` given `ms` to settle: undefined when it hadn't by then; anything else it ends with stays as it is. */
async function within<T>(ms: number, wait: (context: Context) => Promise<T>): Promise<T | undefined> {
  const timeout = AbortSignal.timeout(ms);
  return wait(withAbortSignal(timeout, context)).catch((error) => {
    if (timeout.aborted) return undefined;
    throw error;
  });
}
