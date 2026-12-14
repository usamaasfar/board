import type { PageView } from "./pages.ts";
import type { Diff } from "./sandbox.ts";
import type { Status, Task } from "./tasks.ts";

/** A room's manager (`manager`) or one of its sessions, by its number in the room. */
export type SessionKey = "manager" | number;

/** A manager or session now. */
export type SessionView = {
  key: SessionKey;
  worker: string;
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

/** A room now. */
export type RoomView = {
  id: number;
  title: string;
  createdAt: number;
  activeAt: number;
  closedAt?: number;
  /** Its manager asked the coding agent for a decision. */
  waiting: boolean;
  working: boolean;
  /** Its work's branch: `board/<board>/room-<n>`. */
  branch: string;
  /** `running` while its VM runs, `idle` with only its clone, `none` without a clone. */
  sandbox: "running" | "idle" | "none";
  /** When a closed room's sandbox is removed, and the room can't open again; absent while it's open. */
  removeAt?: number;
  /**
   * Its work against the commit it opened on, uncommitted work included: in its sandbox as its VM last reported it, or
   * on its branch. Absent when it has none anywhere, or its sandbox's hasn't been reported yet.
   */
  diff?: Diff;
  /** When its VM reported `diff`, if before this Board process started: work since may not show. */
  observedAt?: number;
  /** Git transfers and cleanup under way: `pull main`, `close`. */
  operations: string[];
  /** The manager first, then the sessions by number. */
  sessions: SessionView[];
  cost?: number;
};

/** The whole Board now, as the TUI's overview stream sends it. */
export type BoardView = {
  name: string;
  cwd: string;
  statuses: Status[];
  /** The workers managers start sessions of, in `board.yaml` order. */
  workers: string[];
  rooms: RoomView[];
  tasks: Task[];
  pages: PageView[];
};
