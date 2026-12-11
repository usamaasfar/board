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
  /** Where it may write pages, by path (`design`, `*`): each covers the pages under it. Every agent reads every page. */
  pages: z.record(z.string(), z.literal("write")),
  /** MCP servers its sessions get the tools of, by name. */
  mcp: z.array(z.string()),
});
export type Agent = z.infer<typeof Agent>;

/** A sandbox template, from `board.yaml`: what each sandbox made from it runs. */
export const Template = z.object({
  name: z.string(),
  /** An OCI image: `node:24`. */
  image: z.string(),
  /** Runs once in the repo clone when a sandbox is made, before any session starts. */
  setup: z.string().optional(),
  cpus: z.number(),
  /** MiB. */
  memory: z.number(),
  /** MiB. */
  disk: z.number(),
});
export type Template = z.infer<typeof Template>;

/** What a status means to the board: its glyph and color, and whether its tasks are open or closed. */
export const StatusKind = z.enum(["backlog", "todo", "working", "completed", "canceled"]);
export type StatusKind = z.infer<typeof StatusKind>;

/** A task status, from `board.yaml`. */
export const Status = z.object({ name: z.string(), description: z.string(), kind: StatusKind });
export type Status = z.infer<typeof Status>;

/** A task label, from `board.yaml`. */
export const Label = z.object({ name: z.string(), description: z.string(), color: z.string().optional() });
export type Label = z.infer<typeof Label>;

/** A channel, from `board.yaml`. */
export const Channel = z.object({ name: z.string(), description: z.string() });
export type Channel = z.infer<typeof Channel>;

export const Task = z.object({
  /** `t-<n>`, board-wide: `t-1`. Numbers are never reused. */
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.string(),
  /** Names, kept even when a label is removed from `board.yaml`. */
  labels: z.array(z.string()),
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
  /** The sandbox it works in, for good, with the coding tools. Without one it has no coding tools. */
  sandbox: z.string().optional(),
  /** Epoch ms. */
  startedAt: z.number(),
});
export type Session = z.infer<typeof Session>;

/** A microVM with its own clone of the repo on its own branch, shared by the sessions that work in it. */
export const Sandbox = z.object({
  /** `sb-4`. Numbers are never reused. */
  id: z.string(),
  /** The template it was made from. */
  template: z.string(),
  /** `board/sb-4`. */
  branch: z.string(),
  /** Absolute: the clone on the host, mounted at the same path in the VM, where its sessions work. */
  path: z.string(),
  /** The commit it started from. */
  base: z.string(),
  /** Epoch ms. */
  createdAt: z.number(),
});
export type Sandbox = z.infer<typeof Sandbox>;

/** An entry of a folder in a sandbox's clone. */
export const FileEntry = z.discriminatedUnion("kind", [
  /** `files`: how many files it holds, at any depth. */
  z.object({ kind: z.literal("folder"), name: z.string(), files: z.number() }),
  /** `size` in bytes; `modifiedAt` epoch ms. */
  z.object({ kind: z.literal("file"), name: z.string(), size: z.number(), modifiedAt: z.number() }),
]);
export type FileEntry = z.infer<typeof FileEntry>;

/**
 * A path in a sandbox's clone: a folder's entries (folders first, then files, each by name), or a file's text. Only
 * the repo's files show: tracked and untracked ones, never ignored ones.
 */
export const SandboxPath = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), entries: z.array(FileEntry) }),
  z.object({
    kind: z.literal("file"),
    size: z.number(),
    /** Missing when the file is binary, a symbolic link or too large to show, as `skipped` says. */
    text: z.string().optional(),
    skipped: z.enum(["binary", "link", "large"]).optional(),
  }),
]);
export type SandboxPath = z.infer<typeof SandboxPath>;

/** A Slack-like thread: a Pi Durable conversation without a model, whose entries are its messages. */
export const Thread = z.object({
  /** Board-wide number; addressed as `<channel>/<id>`: `api/23`. */
  id: z.number(),
  channel: z.string(),
  conversation: z.number(),
  /** Sessions in it, put there by the manager: they read it, post in it, and get its messages. */
  members: z.array(z.string()),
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
  /** The `name` in its frontmatter: a skill's, which must match its path. */
  name: z.string().optional(),
  /** The `description` in its frontmatter: when to load a skill. */
  description: z.string().optional(),
  conversation: z.number(),
  /** A session id, or `manager`. */
  createdBy: z.string(),
  editedBy: z.string(),
  /** Epoch ms. */
  createdAt: z.number(),
  editedAt: z.number(),
});
export type Page = z.infer<typeof Page>;

const PageText = z.object({ path: z.string(), text: z.string() });

export const Message = z.object({
  /** A session id, or `manager`. */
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
  labels: z.array(Label),
  agents: z.array(Agent),
  channels: z.array(Channel),
  templates: z.array(Template),
  tasks: z.array(Task),
  sessions: z.array(Session),
  sandboxes: z.array(Sandbox),
  threads: z.array(Thread),
  pages: z.array(Page),
  /** Ids of the sessions working on a run. */
  busy: z.array(z.string()),
  /** Ids of the sandboxes whose VM runs. */
  runningSandboxes: z.array(z.string()),
});
export type Board = z.infer<typeof Board>;

/** A command's output as it comes, then its exit code. */
export const Exec = z.union([z.object({ output: z.string() }), z.object({ code: z.number() })]);
export type Exec = z.infer<typeof Exec>;

/** Pi Durable's view of a conversation: its newest entries and live documents. Passed through as is. */
const View = type<ConversationView>();

export type { ConversationView };

const id = z.object({ id: z.string() });

export const contract = {
  /** The board now, then again after every change. */
  board: oc.output(asyncIteratorObject(Board)),
  /** Reads `board.yaml` again and uses it from now on; any problem leaves the board as it was. */
  reload: oc.output(z.object({ name: z.string() })),

  task: {
    /** `t-3`, `T-3` or `3`. */
    show: oc.input(id).output(Task),
    /** In the first status unless `status` names one. */
    create: oc
      .input(
        z.object({
          title: z.string().min(1),
          description: z.string().default(""),
          status: z.string().optional(),
          labels: z.array(z.string()).optional(),
        }),
      )
      .output(Task),
    /** Changes what's given; the assignees hear what changed. */
    update: oc
      .input(
        z.object({
          id: z.string(),
          title: z.string().min(1).optional(),
          description: z.string().optional(),
          status: z.string().optional(),
          labels: z.array(z.string()).optional(),
        }),
      )
      .output(Task),
    /** For good; the assignees hear of it. */
    delete: oc.input(z.object({ ids: z.array(z.string()).min(1) })).output(z.array(Task)),
    /** Assign to sessions (`frontender-1`); each gets the task. `thread` (`api/23`) has the context: they join it. */
    assign: oc
      .input(z.object({ id: z.string(), sessions: z.array(z.string()).min(1), thread: z.string().optional() }))
      .output(Task),
    /** Takes sessions off the task; they stay, and hear of it. */
    unassign: oc.input(z.object({ id: z.string(), from: z.array(z.string()).min(1) })).output(Task),
  },

  session: {
    /** A new session of `agent`, idle until it gets work; in `sandbox` it has the coding tools. */
    create: oc.input(z.object({ agent: z.string(), sandbox: z.string().optional() })).output(Session),
    /** A session's conversation now, then again after every change. */
    watch: oc.input(id).output(asyncIteratorObject(View)),
    /** A page of its transcript, as a view: page 1 is the newest 50 entries, page 2 the 50 before. */
    show: oc.input(z.object({ id: z.string(), page: z.number().int().positive().default(1) })).output(View),
    /** Stops the current run; the session stays. */
    stop: oc.input(id).output(z.void()),
    /** Goes on with a run that ended without an answer (stopped, failed), where it left off. */
    resume: oc.input(id).output(z.void()),
    /** Deletes its conversation for good. Not yet: Pi Durable can't delete conversations. */
    delete: oc.input(id).output(z.void()),
  },

  thread: {
    /** A new thread in `channel`, the manager's `text` its first message; `members` are in it from the start. */
    create: oc
      .input(z.object({ channel: z.string(), text: z.string().min(1), members: z.array(z.string()).default([]) }))
      .output(z.object({ thread: z.string() })),
    /** Posts as the manager: to every member, or only to the sessions it mentions (`@frontender-2`). */
    send: oc.input(z.object({ thread: z.string(), text: z.string().min(1) })).output(z.object({ thread: z.string() })),
    /** A page of messages, oldest first: page 1 is the newest 50, page 2 the 50 before. */
    show: oc
      .input(z.object({ id: z.string(), page: z.number().int().positive().default(1) }))
      .output(z.object({ thread: Thread, messages: z.array(Message) })),
    /** Messages where every word of `query` appears, newest first, in `threads` or in every thread. */
    // `mentioning: "manager"` is the manager's inbox.
    search: oc
      .input(
        z.object({
          query: z.string().min(1).optional(),
          threads: z.array(z.string()).optional(),
          /** Only messages others wrote that mention it. */
          mentioning: z.string().optional(),
        }),
      )
      .output(z.array(z.object({ thread: z.string(), message: Message }))),
    /** A thread's newest messages now, then again after every change. */
    watch: oc.input(id).output(asyncIteratorObject(z.array(Message))),
    /** Adds sessions; each hears of it. */
    assign: oc.input(z.object({ id: z.string(), sessions: z.array(z.string()).min(1) })).output(Thread),
    /** Takes sessions out; each hears of it. */
    unassign: oc.input(z.object({ id: z.string(), sessions: z.array(z.string()).min(1) })).output(Thread),
    /** For good, with its messages; its members hear of it. */
    delete: oc.input(id).output(Thread),
  },

  page: {
    /** A page's text now, then again after every edit. */
    watch: oc.input(z.object({ path: z.string() })).output(asyncIteratorObject(z.string())),
    show: oc.input(z.object({ path: z.string() })).output(z.object({ page: Page, text: z.string() })),
    /** Creates or replaces a page, as the manager. */
    write: oc.input(PageText).output(Page),
    /** Saves only changed text as new versions, in one commit. */
    import: oc
      .input(z.object({ pages: z.array(PageText) }))
      .output(z.object({ created: z.number(), updated: z.number(), unchanged: z.number() })),
    /** Reads the page and its descendants together. The path may have only descendants. */
    export: oc.input(z.object({ path: z.string() })).output(z.array(PageText)),
    /** Replaces text, as the manager: each `old` appears exactly once, edits don't overlap; one version, or none. */
    edit: oc
      .input(z.object({ path: z.string(), edits: z.array(z.object({ old: z.string(), new: z.string() })).min(1) }))
      .output(Page),
    /** Pages under `under` (every page when absent) where every word of `query` is in the path, title or text. */
    search: oc.input(z.object({ query: z.string().min(1), under: z.string().optional() })).output(z.array(Page)),
    /** Deletes a page; the pages under it stay. */
    delete: oc.input(z.object({ path: z.string() })).output(z.void()),
  },

  sandbox: {
    /** Clones `cwd`, starts the VM and runs the template's setup; the first template by default. */
    create: oc
      .input(z.object({ template: z.string().optional() }))
      .output(z.object({ sandbox: Sandbox, setup: z.string() })),
    /** What the sandbox changed since its base, uncommitted work included; only `paths` when given. */
    diff: oc
      .input(z.object({ id: z.string(), paths: z.array(z.string()).default([]), stat: z.boolean().default(false) }))
      .output(z.string()),
    /** Runs `command` with `sh` in the VM, in the clone: its output as it comes, then its exit code. */
    exec: oc.input(z.object({ id: z.string(), command: z.string().min(1) })).output(asyncIteratorObject(Exec)),
    /** A folder or file in its clone (`src/auth`; the top by default) now, then again after every change. */
    watch: oc
      .input(z.object({ id: z.string(), path: z.string().default("") }))
      .output(asyncIteratorObject(SandboxPath)),
    /** Commits its pending work, then brings its branch to the same branch in `cwd`, fast-forward only. */
    pull: oc.input(id).output(z.string()),
    /** Commits its pending work, then merges the branch in `cwd` into it; its sessions hear of it. */
    push: oc.input(id).output(z.string()),
    /** Stops the VM; the next command starts it again. */
    stop: oc.input(id).output(z.void()),
    /** Stops its sessions, then deletes the VM and the clone; work not pulled needs `force`. */
    delete: oc.input(z.object({ id: z.string(), force: z.boolean().default(false) })).output(z.void()),
  },
};

export type BoardClient = RouterContractClient<typeof contract>;
