import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  type DocumentReader,
  defineDoc,
  type Harness,
  type TaskId,
} from "@earendil-works/pi-durable";
import type { Config, Worker } from "../config/config.ts";
import type { SessionKey } from "../shared/overview.ts";
import type { Task } from "../shared/tasks.ts";

/** A part of a message's model content, as JSON: Pi's `TextContent` or `ImageContent`. */
type Part = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/**
 * One line of work with its own manager, its sessions and its sandbox: a clone of the repo on `branch`, from `base`.
 * The manager's conversation is the room's conversation.
 */
export type Room = {
  /** `#3` is 3. Numbers are never reused. */
  id: number;
  title: string;
  conversation: ConversationId;
  /** The commit checked out in the repo when the room opened: where its branch starts. */
  base: string;
  /** `board/<board>/room-<id>`: its work's branch, in its clone. Its Board's alone. */
  branch: string;
  /** Epoch ms. */
  createdAt: number;
  /** The last message in or out of the room, or its last use of the sandbox. */
  activeAt: number;
  /** When the coding agent last closed it. 32 days later its sandbox is removed, and it can't open again. */
  closedAt?: number;
  /** Its manager asked for a decision; the coding agent's next message answers it. */
  waiting?: boolean;
  /** The initial message, kept only until it's admitted to the manager's conversation, a commit later. */
  first?: { requestId: string; content: Part[] };
  /**
   * Its close is under way: its work and its VM stopping. What the coding agent sends
   * meanwhile waits here, and the commit that ends the close reopens the room with it: nothing sent after a close is
   * stopped or cleaned up by it. `task` is the close's: a close that faulted leaves this behind, and it's ignored.
   */
  closing?: { task: TaskId; reopen: boolean; messages: { requestId: string; content: Part[] }[] };
};

/** A running instance of a worker in one room: one Pi Durable conversation, reached only by the room's manager. */
export type Session = {
  room: number;
  /** Its number in the room: `#2`. Numbers are never reused. */
  number: number;
  worker: string;
  conversation: ConversationId;
  /** Epoch ms. */
  startedAt: number;
  /** The first line of the manager's latest message to it, and when it was sent. */
  brief?: { text: string; at: number };
};

/** A page: a Pi Durable conversation whose entries are its versions. Its title and skill fields are its latest's. */
type PageRecord = {
  /** Lowercase segments joined by `/`: `design/product`. */
  path: string;
  conversation: ConversationId;
  /** The entry that holds its latest version, a deletion included. */
  version: number;
  title: string;
  name?: string;
  description?: string;
  /** Its latest version is a deletion: it's left out of listings and search, its history kept. */
  deleted?: boolean;
};

/** Workspace identities and commitments, in one Pi Durable document. */
export type State = {
  rooms: Room[];
  sessions: Session[];
  tasks: Task[];
  /** Legacy index, removed atomically after import. */
  pages?: PageRecord[];
  /** The last numbers used, so ids are never reused. */
  last: { room: number; task: number };
};

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 3,
  migrate: (value, from) => {
    const state = value as unknown as State;
    // Rooms before version 2 kept their work on `board/room-<id>`, and still do.
    const rooms = from < 2 ? state.rooms.map((room) => ({ ...room, branch: `board/room-${room.id}` })) : state.rooms;
    // Sessions before version 3 named their worker `agent`.
    const sessions = state.sessions.map(({ agent, ...session }: Session & { agent?: string }) => ({
      ...session,
      worker: session.worker ?? agent ?? "",
    }));
    return { ...state, rooms, sessions };
  },
  scope: "session",
  initial: () => ({ rooms: [], sessions: [], tasks: [], last: { room: 0, task: 0 } }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** An error the caller made, as opposed to a bug: its message is shown as is. */
export class BoardError extends Error {}

/** A plain copy of a document draft: Durable revokes drafts when their commit ends. */
export function copy<T>(draft: T): T {
  return JSON.parse(JSON.stringify(draft));
}

/** The Board's state as committed, read through the Harness, a task, a tool or a prompt section. */
export async function readState(reader: DocumentReader): Promise<Readonly<State>> {
  const state = await reader.snapshot(StateDoc, BACKGROUND_CONTEXT);
  if (!state) throw new Error("The Board has no state.");
  return state;
}

/** A conversation that must exist: a room's, a session's or a page's. */
export async function openConversation(harness: Harness, id: ConversationId): Promise<Conversation> {
  const conversation = await harness.conversation(id, BACKGROUND_CONTEXT);
  if (!conversation) throw new Error(`Conversation ${id} is missing.`);
  return conversation;
}

export function findRoom(state: Pick<State, "rooms">, id: number): Room {
  const room = state.rooms.find((room) => room.id === id);
  if (!room) throw new BoardError(`No room #${id}.`);
  return room;
}

/** The manager, or a session, of a room. */
export type Who = { room: Room; session?: Session };

/** The worker a participant runs: the manager, or a session's worker while `board.yaml` still has it. */
export function workerOf(config: Config, who: Who): Worker | undefined {
  return who.session ? config.workers.find((worker) => worker.name === who.session?.worker) : config.manager;
}

/** A room's manager, or one of its sessions by its number. */
export function findWho(state: Readonly<State>, id: number, key: SessionKey): Who {
  return key === "manager" ? { room: findRoom(state, id) } : findSession(state, id, key);
}

export function findSession(state: Readonly<State>, id: number, number: number): Required<Who> {
  const room = findRoom(state, id);
  const session = state.sessions.find((s) => s.room === id && s.number === number);
  if (!session) throw new BoardError(`#${id} has no session #${number}.`);
  return { room, session };
}

/** The room and session `conversation` belongs to, by its id. */
export function whoIs(state: Readonly<State>, conversation: ConversationId): Who | undefined {
  const session = state.sessions.find((session) => session.conversation === conversation);
  const room = state.rooms.find((room) => (session ? room.id === session.room : room.conversation === conversation));
  return room && { room, session };
}

/** The conversations of a room: its manager's, then its sessions'. */
export function roomConversations(state: Readonly<State>, room: Room): ConversationId[] {
  return [room.conversation, ...state.sessions.filter((s) => s.room === room.id).map((s) => s.conversation)];
}

/** `#2 engineer`: how a session signs its answers to its manager. */
export const sessionLabel = (session: Pick<Session, "number" | "worker">) => `#${session.number} ${session.worker}`;

/** Whether a message's sender is a session (`#2 engineer`), reporting to its manager. */
export const fromSession = (from: string) => from.startsWith("#");
