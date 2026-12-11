import { defineDoc, defineEntry } from "@earendil-works/pi-durable";
import type { Message, Page, Sandbox, Session, Task, Thread } from "../contract/index.ts";

/** Everything the board keeps besides transcripts and messages, in one Pi Durable document. */
export type State = {
  tasks: Task[];
  sessions: Session[];
  sandboxes: Sandbox[];
  threads: Thread[];
  pages: Page[];
  /** The last numbers used, so ids are never reused; sessions count per agent. */
  last: { task: number; sandbox: number; thread: number; sessions: Record<string, number> };
};

/** The fields that differ in older versions. */
type Old = {
  tasks: (Omit<Task, "labels"> & { labels?: string[] })[];
  sessions: (Session & { workspace?: string })[];
  sandboxes?: Sandbox[];
  pages?: (Page & { links?: string[] })[];
  threads: (Omit<Thread, "members"> & { subscribers?: string[]; members?: string[] })[];
  last: Omit<State["last"], "sandbox"> & { sandbox?: number; workspace?: number };
};

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 6,
  scope: "session",
  // 2 adds pages. 3 replaces workspaces with sandboxes: old workspaces are dropped, and their sessions keep their
  // transcripts but get no environment. 4 makes threads' subscribers their members. 5 stops storing page links.
  // 6 adds task labels.
  migrate: (value) => {
    const { tasks, sessions, sandboxes = [], pages = [], threads, last } = value as unknown as Old;
    const { workspace: _, sandbox = 0, ...counters } = last;
    return {
      tasks: tasks.map(({ labels = [], ...task }) => ({ ...task, labels })),
      sessions: sessions.map(({ workspace: __, ...session }) => session),
      sandboxes,
      threads: threads.map(({ subscribers = [], members = subscribers, ...thread }) => ({ ...thread, members })),
      pages: pages.map(({ links: ___, ...page }) => page),
      last: { ...counters, sandbox },
    };
  },
  initial: () => ({
    tasks: [],
    sessions: [],
    sandboxes: [],
    threads: [],
    pages: [],
    last: { task: 0, sandbox: 0, thread: 0, sessions: {} },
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
