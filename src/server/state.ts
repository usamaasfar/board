import { defineDoc, defineEntry } from "@earendil-works/pi-durable";
import type { Message, Page, Session, Task, Thread, Workspace } from "../contract/index.ts";

/** Everything the board keeps besides transcripts and messages, in one Pi Durable document. */
export type State = {
  tasks: Task[];
  sessions: Session[];
  workspaces: Workspace[];
  threads: Thread[];
  pages: Page[];
  /** The last numbers used, so ids are never reused; sessions count per agent. */
  last: { task: number; workspace: number; thread: number; sessions: Record<string, number> };
};

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 2,
  scope: "session",
  // 2 adds pages.
  migrate: (value) => ({ pages: [], ...value }) as unknown as State,
  initial: () => ({
    tasks: [],
    sessions: [],
    workspaces: [],
    threads: [],
    pages: [],
    last: { task: 0, workspace: 0, thread: 0, sessions: {} },
  }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** A thread message: the entries of a thread's conversation. */
export const MessageEntry = defineEntry<Message>("board.message");

/** A page version: the entries of a page's conversation, the newest is the page. */
export const PageEntry = defineEntry<{ text: string; by: string; at: number }>("board.page");

/** A plain copy of a document draft: Durable revokes drafts when their commit ends. */
export function copy<T>(draft: T): T {
  return JSON.parse(JSON.stringify(draft));
}
