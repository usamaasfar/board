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

/** The state before version 5: 1 had no pages, 1 and 2 workspaces, 1 to 3 thread subscribers, all of them page links. */
type Old = Omit<State, "sessions" | "sandboxes" | "pages" | "threads" | "last"> & {
  sessions: (Session & { workspace?: string })[];
  sandboxes?: Sandbox[];
  pages?: (Page & { links?: string[] })[];
  threads: (Omit<Thread, "members"> & { subscribers?: string[]; members?: string[] })[];
  last: Omit<State["last"], "sandbox"> & { sandbox?: number; workspace?: number };
  workspaces?: unknown;
};

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 5,
  scope: "session",
  // 2 adds pages. 3 replaces workspaces with sandboxes: old workspaces are dropped, and their sessions keep their
  // transcripts but get no environment. 4 makes threads' subscribers their members. 5 stops storing page links.
  migrate: (value) => {
    const { sessions, sandboxes = [], pages = [], threads, last, workspaces: _, ...rest } = value as unknown as Old;
    const { workspace: __, sandbox = 0, ...counters } = last;
    return {
      ...rest,
      sessions: sessions.map(({ workspace: ___, ...session }) => session),
      sandboxes,
      threads: threads.map(({ subscribers = [], members = subscribers, ...thread }) => ({ ...thread, members })),
      pages: pages.map(({ links: ____, ...page }) => page),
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
