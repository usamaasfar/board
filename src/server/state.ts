import { defineDoc, defineEntry } from "@earendil-works/pi-durable";
import type { Page, Sandbox, Session, Task } from "../contract/index.ts";

/** Everything the board keeps besides transcripts and page versions, in one Pi Durable document. */
export type State = {
  tasks: Task[];
  sessions: Session[];
  sandboxes: Sandbox[];
  pages: Page[];
  /** The last numbers used, so ids are never reused. Sessions are numbered per sandbox, which keeps them all. */
  last: { task: number; sandbox: number };
};

/** The fields that differ in older versions. */
type Old = {
  tasks: (Omit<Task, "labels"> & { labels?: string[] })[];
  sessions: (Session & { workspace?: string })[];
  sandboxes?: (Omit<Sandbox, "title"> & { title?: string })[];
  pages?: (Page & { links?: string[] })[];
  last: { task: number; sandbox?: number };
};

export const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 8,
  scope: "session",
  // 2 adds pages. 3 replaces workspaces with sandboxes: old workspaces are dropped, and their sessions keep their
  // transcripts but get no environment. 4 makes threads' subscribers their members. 5 stops storing page links.
  // 6 adds task labels. 7 drops threads, whose conversations stay unreferenced, and gives sandboxes a title.
  // 8 numbers sessions per sandbox, so the board-wide counters go.
  migrate: (value) => {
    const { tasks, sessions, sandboxes = [], pages = [], last } = value as unknown as Old;
    return {
      tasks: tasks.map(({ labels = [], ...task }) => ({ ...task, labels })),
      sessions: sessions.map(({ workspace: _, ...session }) => session),
      sandboxes: sandboxes.map(({ title = "", ...sandbox }) => ({ ...sandbox, title })),
      pages: pages.map(({ links: __, ...page }) => page),
      last: { task: last.task, sandbox: last.sandbox ?? 0 },
    };
  },
  initial: () => ({ tasks: [], sessions: [], sandboxes: [], pages: [], last: { task: 0, sandbox: 0 } }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** A page version: the entries of a page's conversation, the newest is the page. */
export const PageEntry = defineEntry<{ text: string; by: string; at: number }>("board.page");

/** A plain copy of a document draft: Durable revokes drafts when their commit ends. */
export function copy<T>(draft: T): T {
  return JSON.parse(JSON.stringify(draft));
}
