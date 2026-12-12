import { defineDoc, defineEntry } from "@earendil-works/pi-durable";
import type { Page, Room, Session, Task } from "../types.ts";

/** Everything a workspace keeps besides transcripts and page versions, in one Pi Durable document. */
export interface State {
  rooms: Room[];
  tasks: Task[];
  sessions: Session[];
  pages: Page[];
  /** The last numbers used, so ids are never reused; sessions count per agent. */
  last: { room: number; task: number; sessions: Record<string, number> };
}

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 1,
  scope: "session",
  initial: () => ({ rooms: [], tasks: [], sessions: [], pages: [], last: { room: 0, task: 0, sessions: {} } }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** What reaches a manager or a session: from `user` (the coding agent), `manager`, or a session id. */
export interface Message {
  from: string;
  text: string;
  /** Epoch ms. */
  at: number;
}

/** A message as the transcript of the one it reached shows it. */
export const MessageEntry = defineEntry<Message>("board.message");

/** A page version: the entries of a page's conversation, the newest is the page. */
export const PageEntry = defineEntry<{ text: string; by: string; at: number }>("board.page");

/** A plain copy of a document draft: Durable revokes drafts when their commit ends. */
export function copy<T>(draft: T): T {
  return JSON.parse(JSON.stringify(draft));
}
