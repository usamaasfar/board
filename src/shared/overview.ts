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
  /** Model tokens used, including input, output and cache. */
  tokens: number;
  /** Dollars spent; unknown when it hasn't run or its model has no prices. */
  cost?: number;
};

/** A room's sandbox now: starting, failed, running, idle (clone only), or none (no clone). */
export type SandboxStatus = "starting" | "failed" | "running" | "idle" | "none";

/** A room now. */
export type RoomView = {
  id: number;
  title: string;
  createdAt: number;
  activeAt: number;
  closedAt?: number;
  working: boolean;
  /**
   * When its current continuous stretch of work began, epoch ms; absent while idle. Tracked in memory from observed
   * transitions, seeded on Board start from live task starts; a Board restart may restart the count for a mid-run room.
   */
  workingSince?: number;
  /** Its work's branch: `board/<board>/room-<n>`. */
  branch: string;
  /** Its VM's state: `starting` before it's ready, `failed` if startup failed, `running`, `idle` with only its clone, `none` without a clone. */
  sandbox: SandboxStatus;
  /** When a closed room's sandbox is removed, and the room can't open again; absent while it's open. */
  removeAt?: number;
  /**
   * Its work against the commit it opened on, uncommitted work included, as its VM last reported it. Absent without a
   * sandbox, or before its first report.
   */
  diff?: Diff;
  /** Git transfers and cleanup under way: `pull main`, `close`. */
  operations: string[];
  /** The manager first, then the sessions by number. */
  sessions: SessionView[];
  /** Model tokens used by the manager and workers, including input, output and cache. */
  tokens: number;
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
