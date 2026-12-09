/**
 * The interface between the board server and its clients: the `board` CLI and the TUI.
 * The server implements it; clients import nothing else from the server.
 *
 * Live state follows Pi Durable: a watch yields the current value whenever it changes.
 */
import type { ConversationView } from "@earendil-works/pi-durable";
import { asyncIteratorObject, oc, type RouterContractClient, type } from "@orpc/contract";
import * as z from "zod";

export const Thinking = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** A hire, from `board.yaml`. */
export const Agent = z.object({
  name: z.string(),
  role: z.string(),
  /** `provider/model`: `anthropic/claude-opus-5-5`. */
  model: z.string(),
  thinking: Thinking,
  /** Written inline, or the paths of pages, put in its prompt in order and read again on every request. */
  instructions: z.union([z.string(), z.array(z.string())]),
  /** Skills it can load, by name: the pages under `skills/` (`react` is `skills/react`). */
  skills: z.array(z.string()),
  /** What it may do with pages, by path (`design`, `design/product`, `*`). None: no page tools at all. */
  pages: z.record(z.string(), z.enum(["read", "write"])),
  /** `worktree`: its new sessions get a new worktree when nothing else decides. Unset: they work in the board's `cwd`. */
  workspace: z.literal("worktree").optional(),
  /** MCP servers its sessions get the tools of, by name. */
  mcp: z.array(z.string()),
});
export type Agent = z.infer<typeof Agent>;

/** What a status means to the board: its glyph and color, and whether its tasks are open or closed. */
export const StatusKind = z.enum(["backlog", "todo", "working", "completed", "canceled"]);
export type StatusKind = z.infer<typeof StatusKind>;

/** A task status, from `board.yaml`. */
export const Status = z.object({ name: z.string(), description: z.string(), kind: StatusKind });
export type Status = z.infer<typeof Status>;

/** A channel, from `board.yaml`. */
export const Channel = z.object({ name: z.string(), description: z.string() });
export type Channel = z.infer<typeof Channel>;

export const Task = z.object({
  /** `t-<n>`, board-wide: `t-1`. Numbers are never reused. */
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.string(),
  /** Sessions it was assigned to, in order: `frontender-1`. */
  assignees: z.array(z.string()),
  /** Epoch ms. */
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof Task>;

/** A running instance of an agent: one Pi Durable conversation. */
export const Session = z.object({
  /** Agent name and instance number: `frontender-1`. Numbers are never reused. */
  id: z.string(),
  agent: z.string(),
  conversation: z.number(),
  /** The workspace it works in, for good; none: the board's `cwd`. */
  workspace: z.string().optional(),
  /** Epoch ms. */
  startedAt: z.number(),
});
export type Session = z.infer<typeof Session>;

/** A git worktree on its own branch, shared by the sessions that work in it. */
export const Workspace = z.object({
  /** `ws-4`. Numbers are never reused. */
  id: z.string(),
  /** `board/ws-4`. */
  branch: z.string(),
  /** Absolute. */
  path: z.string(),
  /** The commit it started from. */
  base: z.string(),
  /** Epoch ms. */
  createdAt: z.number(),
});
export type Workspace = z.infer<typeof Workspace>;

/** A Slack-like thread: a Pi Durable conversation without a model, whose entries are its messages. */
export const Thread = z.object({
  /** Board-wide number; addressed as `<channel>/<id>`: `api/23`. */
  id: z.number(),
  channel: z.string(),
  conversation: z.number(),
  /** Sessions that get every new message as input, except their own. */
  subscribers: z.array(z.string()),
  /** The start of the first message, for lists. */
  preview: z.string(),
  messages: z.number(),
  /** Epoch ms. */
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Thread = z.infer<typeof Thread>;

/** A markdown page, like Notion's: a Pi Durable conversation without a model, whose entries are its versions. */
export const Page = z.object({
  /** Lowercase segments joined by `/`: `design/product`. A page holds the pages under its path. */
  path: z.string(),
  /** Its first `# ` heading, else the last segment of its path. */
  title: z.string(),
  /** The `description` in its frontmatter: what a skill is for. */
  description: z.string().optional(),
  /** Pages it links to with `[[path]]`. */
  links: z.array(z.string()),
  conversation: z.number(),
  /** A session id, or `captain`. */
  createdBy: z.string(),
  editedBy: z.string(),
  /** Epoch ms. */
  createdAt: z.number(),
  editedAt: z.number(),
});
export type Page = z.infer<typeof Page>;

export const Message = z.object({
  /** A session id, or `captain`. */
  author: z.string(),
  text: z.string(),
  /** Epoch ms. */
  at: z.number(),
});
export type Message = z.infer<typeof Message>;

export const Board = z.object({
  name: z.string(),
  /** Absolute: the repository agents work on. */
  cwd: z.string(),
  statuses: z.array(Status),
  agents: z.array(Agent),
  channels: z.array(Channel),
  tasks: z.array(Task),
  sessions: z.array(Session),
  workspaces: z.array(Workspace),
  threads: z.array(Thread),
  pages: z.array(Page),
  /** Ids of the sessions working on a run. */
  busy: z.array(z.string()),
});
export type Board = z.infer<typeof Board>;

/** Pi Durable's view of a conversation: its newest entries and live documents. Passed through as is. */
const View = type<ConversationView>();

export type { ConversationView };

const id = z.object({ id: z.string() });

export const contract = {
  /** The board now, then again after every change. */
  board: oc.output(asyncIteratorObject(Board)),

  task: {
    /** `t-3`, `T-3` or `3`. */
    show: oc.input(id).output(Task),
    create: oc.input(z.object({ title: z.string().min(1), description: z.string().default("") })).output(Task),
    /**
     * Assign to sessions (`frontender-1`) and agents (`frontender`), which start new sessions. New sessions work in
     * `ws`, else in the workspace of the sessions named, else in a new one. `thread` (`api` for a new one, `api/23`)
     * carries the assignment; one opens in `general` when two or more sessions share the workspace.
     */
    assign: oc
      .input(
        z.object({
          id: z.string(),
          to: z.array(z.string()).min(1),
          ws: z.string().optional(),
          thread: z.string().optional(),
        }),
      )
      .output(z.object({ task: Task, sessions: z.array(Session), thread: z.string().optional() })),
    move: oc.input(z.object({ id: z.string(), status: z.string() })).output(Task),
  },

  session: {
    /** A session's conversation now, then again after every change. */
    watch: oc.input(id).output(asyncIteratorObject(View)),
    /** Stops the current run; the session stays. */
    stop: oc.input(id).output(z.void()),
  },

  thread: {
    /** Post as the captain: `to` is a channel (`api`) for a new thread, or a thread (`api/23`, `23`). */
    send: oc
      .input(z.object({ to: z.string(), text: z.string().min(1), subscribe: z.array(z.string()).default([]) }))
      .output(z.object({ thread: z.string() })),
    /** A thread's newest messages now, then again after every change. */
    watch: oc.input(id).output(asyncIteratorObject(z.array(Message))),
    /** Makes a session follow a thread, or stop following it. */
    subscribe: oc
      .input(z.object({ thread: z.string(), session: z.string(), follow: z.boolean() }))
      .output(z.object({ thread: z.string() })),
  },

  page: {
    /** A page's text now, then again after every edit. */
    watch: oc.input(z.object({ path: z.string() })).output(asyncIteratorObject(z.string())),
    show: oc.input(z.object({ path: z.string() })).output(z.object({ page: Page, text: z.string() })),
    /** Creates or replaces a page, as the captain. */
    write: oc.input(z.object({ path: z.string(), text: z.string() })).output(Page),
    /** Removes a page; the pages under it stay. */
    rm: oc.input(z.object({ path: z.string() })).output(z.void()),
  },

  ws: {
    /** What the workspace changed since its base, uncommitted work included. */
    diff: oc.input(z.object({ id: z.string(), stat: z.boolean().default(false) })).output(z.string()),
    /** Commits its pending work, then merges its branch into the branch checked out in `cwd`. */
    merge: oc.input(z.object({ id: z.string(), message: z.string().optional() })).output(z.string()),
    /** Removes the worktree and its branch; unmerged work needs `force`. */
    rm: oc.input(z.object({ id: z.string(), force: z.boolean().default(false) })).output(z.void()),
  },
};

export type BoardClient = RouterContractClient<typeof contract>;
