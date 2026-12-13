/** Types the Board runtime and the terminal share: configuration, tasks, sandboxes, and the overview the TUI shows. */

type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** The manager, or an agent from `board.yaml`. */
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
  /** Where it may write pages (`design`, `*`): only the manager writes. Everyone reads every page. */
  pages: string[];
};

/** The sandbox every room gets, from `board.yaml`. Sizes in MiB. */
export type Template = {
  /** An OCI image: `node:24`. */
  image: string;
  /** Runs once in a new clone, before anyone works in it. */
  setup?: string;
  cpus: number;
  memory: number;
  disk: number;
};

/** What a status means: whether its tasks are outstanding or closed. */
export type StatusKind = "backlog" | "todo" | "working" | "completed" | "canceled";

export type Status = { name: string; description: string; kind: StatusKind };

/** A commitment the coding agent tracks across rooms. Rooms refer to it by id; nothing assigns it. */
export type Task = {
  /** `t-3`. Numbers are never reused. */
  id: string;
  title: string;
  description: string;
  status: string;
  /** Epoch ms. */
  createdAt: number;
  updatedAt: number;
};

/** A file a room's work changed: its `git diff` status (`A`, `M`, `D`, …) and the lines added and removed. */
export type FileChange = { path: string; status: string; added: number; removed: number };

/** A room's work against the commit it opened on: each file it changed, and the lines added and removed in all. */
export type Diff = { files: FileChange[]; added: number; removed: number };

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
  | { kind: "file"; size: number; text?: string; skipped?: "binary" | "link" | "large" }
  | { kind: "missing"; reason: string };

/** A room's manager (`manager`) or one of its sessions, by its number in the room. */
export type SessionKey = "manager" | number;

/** A manager or session as the overview shows it. */
export type SessionView = {
  key: SessionKey;
  agent: string;
  working: boolean;
  /** What it's doing now: the tool call it runs (`bash  bun test`), or `thinking…`. */
  doing?: string;
  /** The first line of the manager's latest message to a session, and when it was sent. */
  brief?: { text: string; at: number };
  /** `provider/model` it runs, and its thinking level. */
  model?: string;
  thinking?: string;
  /** Share of its model's context window its latest request used, 0–1; unknown after a compaction or before a run. */
  context?: number;
  /** Dollars spent; unknown when it hasn't run or its model has no prices. */
  cost?: number;
};

/** A room as the overview shows it. */
export type RoomView = {
  id: number;
  title: string;
  createdAt: number;
  activeAt: number;
  closedAt?: number;
  /** Its manager asked the coding agent for a decision. */
  waiting: boolean;
  working: boolean;
  /** `board/room-<n>`. */
  branch: string;
  /** `running` while its VM runs, `idle` with only its clone, `none` without a clone. */
  sandbox: "running" | "idle" | "none";
  /** Its work against the commit it opened on, uncommitted work included; absent when it has none anywhere. */
  diff?: Diff;
  /** Git transfers and cleanup under way: `pull main`, `close`. */
  operations: string[];
  /** The manager first, then the sessions by number. */
  sessions: SessionView[];
  cost?: number;
};

/** A page as listed: its latest version's title and skill fields, never its text. */
export type PageView = {
  path: string;
  title: string;
  /** The `name` and `description` in its frontmatter: a skill's. */
  name?: string;
  description?: string;
  /** Its latest version: the id of the entry that holds it. */
  version: number;
};

/** The whole Board now, as the TUI's overview stream sends it. */
export type Overview = {
  name: string;
  cwd: string;
  statuses: Status[];
  /** The manager first, then the agents. */
  agents: Agent[];
  rooms: RoomView[];
  tasks: Task[];
  pages: PageView[];
};

/** A page's latest version, as the page detail stream sends it. */
export type PageVersion = { version: number; text: string; by: string; at: number };
