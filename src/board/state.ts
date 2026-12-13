import { type ConversationId, defineDoc, defineEntry } from "@earendil-works/pi-durable";
import type { Task } from "../types.ts";

/** A part of a message's model content, as JSON: Pi's `TextContent` or `ImageContent`. */
type Part = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/**
 * One line of work with its own manager, its sessions and its sandbox: a clone of the repo on `board/room-<id>`, from
 * `base`. The manager's conversation is the room's conversation.
 */
export type Room = {
  /** `#3` is 3. Numbers are never reused. */
  id: number;
  title: string;
  conversation: ConversationId;
  /** The commit checked out in the repo when the room opened: where its branch starts. */
  base: string;
  /** Epoch ms. */
  createdAt: number;
  /** The last message in or out of the room, or its last use of the sandbox. */
  activeAt: number;
  /** When the coding agent closed it. */
  closedAt?: number;
  /** Its manager asked for a decision; the coding agent's next message answers it. */
  waiting?: boolean;
  /** The initial message, kept only until it's admitted to the manager's conversation, a commit later. */
  first?: { requestId: string; content: Part[] };
};

/** A running instance of an agent in one room: one Pi Durable conversation, reached only by the room's manager. */
export type Session = {
  room: number;
  /** Its number in the room: `#2`. Numbers are never reused. */
  number: number;
  agent: string;
  conversation: ConversationId;
  /** Epoch ms. */
  startedAt: number;
  /** The first line of the manager's latest message to it, and when it was sent. */
  brief?: { text: string; at: number };
};

/** `#2 engineer`: how a session signs its answers to its manager. */
export const sessionLabel = (session: Pick<Session, "number" | "agent">) => `#${session.number} ${session.agent}`;

/** A page: a Pi Durable conversation whose entries are its versions. Its title and skill fields are its latest's. */
export type PageRecord = {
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

/** Everything a Board keeps besides transcripts and page versions, in one Pi Durable document. */
export type State = {
  rooms: Room[];
  sessions: Session[];
  tasks: Task[];
  pages: PageRecord[];
  /** The last numbers used, so ids are never reused. */
  last: { room: number; task: number };
};

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 1,
  scope: "session",
  initial: () => ({ rooms: [], sessions: [], tasks: [], pages: [], last: { room: 0, task: 0 } }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** A page version: its text, or `null` for a deletion; who wrote it (`coding agent`, `#3 manager`) and when. */
export const PageEntry = defineEntry<{ text: string | null; by: string; at: number }>("board.page");

/** A plain copy of a document draft: Durable revokes drafts when their commit ends. */
export function copy<T>(draft: T): T {
  return JSON.parse(JSON.stringify(draft));
}

/** An error the caller made, as opposed to a bug: its message is shown as is. */
export class BoardError extends Error {}
