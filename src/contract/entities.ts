import * as z from "zod";

/** Milliseconds since the Unix epoch. */
const Time = z.number().int();

/**
 * Who did something: `lead` for the user's agent, or a session id like `frontender·1`.
 * Humans never post, so there is no third kind.
 */
const Participant = z.string();

export const Channel = z.object({
  /** Unique, and the channel's id: `releases`. */
  name: z.string(),
  description: z.string(),
});
export type Channel = z.infer<typeof Channel>;

/** Every message lives in a thread; a channel is a list of threads. */
export const Thread = z.object({
  id: z.string(),
  channel: z.string(),
  title: z.string(),
  /** The task this thread discusses, if any. */
  task: z.string().optional(),
});
export type Thread = z.infer<typeof Thread>;

/** Messages are never edited or deleted. */
export const Message = z.object({
  id: z.string(),
  thread: z.string(),
  author: Participant,
  body: z.string(),
  at: Time,
});
export type Message = z.infer<typeof Message>;

/**
 * - `open`: created, not started yet.
 * - `running`: a session is working on it.
 * - `waiting`: its session is blocked on the tasks in `waitsOn`.
 * - `done`, `failed`: finished, with `result` saying how.
 * - `cancelled`: stopped before finishing, with `result` saying why. Its session, if any, ends.
 */
export const TaskStatus = z.enum(["open", "running", "waiting", "done", "failed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const Task = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: TaskStatus,
  /** The kind of worker that does it, picked by the creator: `frontender`. */
  worker: z.string(),
  /** The session doing it, once one started. One task has at most one session. */
  session: z.string().optional(),
  /** Ids of the tasks it waits on. */
  waitsOn: z.array(z.string()),
  /** A short summary once `done`, or the reason once `failed` or `cancelled`. */
  result: z.string().optional(),
  createdBy: Participant,
  createdAt: Time,
});
export type Task = z.infer<typeof Task>;

/** Pi's thinking levels. */
export const Thinking = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export type Thinking = z.infer<typeof Thinking>;

/** A kind of worker, as configured in `board.yaml`. Only what clients show; the rest stays on the server. */
export const Worker = z.object({
  /** Unique, and the worker's id: `frontender`. */
  name: z.string(),
  role: z.string(),
  /** `provider/model`: `anthropic/claude-opus-5-5`. */
  model: z.string(),
  thinking: Thinking,
});
export type Worker = z.infer<typeof Worker>;

/** One entry in a session's activity. Ids are unique within the session. */
export const Activity = z.discriminatedUnion("kind", [
  z.object({ id: z.string(), kind: z.literal("text"), text: z.string() }),
  z.object({
    id: z.string(),
    kind: z.literal("tool"),
    name: z.string(),
    /** The arguments summarized on one line: `src/api/me.ts`. */
    args: z.string(),
    /** Absent while the tool runs. */
    output: z.string().optional(),
    failed: z.boolean().optional(),
  }),
]);
export type Activity = z.infer<typeof Activity>;

/**
 * A running instance of a worker, working on one task. Its status is its task's status.
 * Ended sessions stay on the board.
 */
export const Session = z.object({
  /** Worker name and instance number, `frontender·1`. Numbers are never reused. */
  id: z.string(),
  worker: z.string(),
  task: z.string(),
  startedAt: Time,
  endedAt: Time.optional(),
  /** In the order it happened. */
  activity: z.array(Activity),
});
export type Session = z.infer<typeof Session>;

/** Everything on a board. Each list is in the order its items were created. */
export const Board = z.object({
  name: z.string(),
  channels: z.array(Channel),
  threads: z.array(Thread),
  messages: z.array(Message),
  tasks: z.array(Task),
  workers: z.array(Worker),
  sessions: z.array(Session),
});
export type Board = z.infer<typeof Board>;
