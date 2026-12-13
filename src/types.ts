/** A workspace's data, shared by the server, the CLI and the TUI. */

type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** The manager, or a hire from `board.yaml`. */
export type Agent = {
  name: string;
  role: string;
  /** `provider/model`: `anthropic/claude-opus-5-5`. */
  model: string;
  thinking: Thinking;
  /** Written inline, or the paths of pages, put in its prompt in order and read again on every request. */
  instructions: string | string[];
  /** Skills it can load, by name: the pages under `skills/` (`react` is `skills/react`). */
  skills: string[];
  /** MCP servers it gets the tools of, by name. */
  mcp: string[];
  /** Where it may write pages (`design`, `*`): only the manager writes. Every agent reads every page. */
  pages: string[];
};

/** The sandbox every room gets one of, from `board.yaml`. Sizes in MiB. */
export type Template = {
  /** An OCI image: `node:24`. */
  image: string;
  /** Runs once in the repo clone, before anyone works in it. */
  setup?: string;
  cpus: number;
  memory: number;
  disk: number;
};

/** What a status means: whether its tasks are open or closed. */
export type StatusKind = "backlog" | "todo" | "working" | "completed" | "canceled";

export type Status = {
  name: string;
  description: string;
  kind: StatusKind;
};

/**
 * One line of work with its own manager, its sessions and its sandbox: a clone of the repo on `board/room-<id>`,
 * from `base`. The manager's conversation is the room's conversation.
 */
export type Room = {
  /** `#3` is 3. Numbers are never reused. */
  id: number;
  title: string;
  conversation: number;
  /** The commit checked out in the repo when the room opened: where its branch starts. */
  base: string;
  /** The branch checked out in the repo when the room opened, if one was: what its changes compare to. */
  from?: string;
  /** Epoch ms. */
  createdAt: number;
  /** The last message in or out of the room, or its last use of the sandbox. */
  activeAt: number;
  /** Epoch ms, when the coding agent closed it; the user's next message opens it again. */
  closedAt?: number;
  needsInput?: boolean;
};

export type Task = {
  /** `t-3`. Numbers are never reused. */
  id: string;
  title: string;
  description: string;
  status: string;
  /** The room working on it. */
  room?: number;
  /** Epoch ms. */
  createdAt: number;
  updatedAt: number;
};

/** A running instance of an agent in one room: one Pi Durable conversation, reached only by the room's manager. */
export type Session = {
  /** Agent name and instance number: `engineer-1`. Numbers are never reused. */
  id: string;
  agent: string;
  room: number;
  conversation: number;
  /** Epoch ms. */
  startedAt: number;
  /** The first line of the manager's latest message to it, and when it was sent. */
  brief?: { text: string; at: number };
};

/** A markdown page: a Pi Durable conversation without a model, whose entries are its versions. */
export type Page = {
  /** Lowercase segments joined by `/`: `design/product`. */
  path: string;
  /** Its first `# ` heading, else the last segment of its path. */
  title: string;
  /** The `name` in its frontmatter: a skill's, which must match its path. */
  name?: string;
  /** The `description` in its frontmatter: when to load a skill. */
  description?: string;
  conversation: number;
  /** `user`, or the manager of a room: `#3`. */
  createdBy: string;
  editedBy: string;
  /** Epoch ms. */
  createdAt: number;
  editedAt: number;
};

/** What reaches a manager or a session: from `user` (the coding agent), `manager`, or a session id. */
export type Message = {
  from: string;
  text: string;
  /** Epoch ms. */
  at: number;
};

/** A file a room's work changed: its `git diff` status (`A`, `M`, `D`, …) and the lines added and removed. */
export type FileChange = { path: string; status: string; added: number; removed: number };

/** A room's work: each file it changed, and the lines added and removed in all. */
export type Diff = { files: FileChange[]; added: number; removed: number };

/**
 * A room's sandbox: `active` while its VM runs, `idle` with only its clone on disk, `removed` once the clone is gone
 * and its work is on its branch in the repo. `diff` is the room's work against the branch it opened from.
 */
export type Sandbox = { room: number; status: "active" | "idle" | "removed"; diff?: Diff };

/** An entry of a folder in a sandbox's clone; `files` counts what a folder holds at any depth. */
export type FileEntry =
  | { kind: "folder"; name: string; files: number }
  | { kind: "file"; name: string; size: number; modifiedAt: number };

/**
 * A path in a sandbox's clone: a folder's entries (folders first, then files, each by name), or a file's text, missing
 * when it's binary, a symbolic link or too large, as `skipped` says. Only the repo's files show, never ignored ones.
 */
export type SandboxPath =
  | { kind: "folder"; entries: FileEntry[] }
  | { kind: "file"; size: number; text?: string; skipped?: "binary" | "link" | "large" };

/** A workspace now, as the TUI shows it. */
export type Board = {
  name: string;
  cwd: string;
  statuses: Status[];
  /** The manager first, then the hires. */
  agents: Agent[];
  sandbox: Template;
  rooms: Room[];
  tasks: Task[];
  sessions: Session[];
  /** Rooms that have or had a sandbox. */
  sandboxes: Sandbox[];
  pages: Page[];
  /** Dollars spent by each room's manager (`manager-3`) and each session. */
  costs: Record<string, number>;
  /** Sessions with a run under way, and rooms whose manager has one: `manager-3`. */
  busy: string[];
  /** What each busy session is doing now: the tool call it runs (`bash  bun test`), or `thinking…`. */
  doing: Record<string, string>;
};
