/** A workspace's data, shared by the server, the CLI and the TUI. */

export type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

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
};

/** The manager: an agent that may write pages, where `pages` says (`design`, `*`). Every agent reads every page. */
export type Manager = Agent & {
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
  /** Epoch ms. */
  createdAt: number;
  /** The last message in or out of the room, or its last use of the sandbox. */
  activeAt: number;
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
  editedBy: string;
  /** Epoch ms. */
  editedAt: number;
};

/** A workspace now, as the TUI shows it. */
export type Snapshot = {
  name: string;
  cwd: string;
  manager: Manager;
  agents: Agent[];
  statuses: Status[];
  rooms: Room[];
  tasks: Task[];
  sessions: Session[];
  pages: Page[];
  /** Conversations with a run under way. */
  busy: number[];
  /** Rooms whose sandbox VM runs. */
  running: number[];
  /** Rooms that have a sandbox. */
  sandboxes: number[];
};
