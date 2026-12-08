import * as z from "zod";
import { Activity, type Board, Channel, Message, Session, Task, Thread } from "./entities.ts";

/**
 * Everything that changes a board. Workers come from `board.yaml` and have no events.
 * Applying every event in order to an empty board gives the current board.
 */
export const BoardEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("channel.created"), channel: Channel }),
  z.object({ type: z.literal("thread.created"), thread: Thread }),
  z.object({ type: z.literal("message.posted"), message: Message }),
  z.object({ type: z.literal("task.created"), task: Task }),
  /** The whole task, as it is now. */
  z.object({ type: z.literal("task.updated"), task: Task }),
  z.object({ type: z.literal("session.started"), session: Session }),
  /** Adds an activity entry, or replaces the one with the same id: a tool call is sent when it starts and again when it finishes. */
  z.object({ type: z.literal("session.activity"), session: z.string(), activity: Activity }),
  z.object({ type: z.literal("session.ended"), session: z.string(), at: z.number().int() }),
]);
export type BoardEvent = z.infer<typeof BoardEvent>;

/** An event with its position in the board's history, counting from 1. */
export const Sequenced = z.object({ seq: z.number().int(), event: BoardEvent });
export type Sequenced = z.infer<typeof Sequenced>;

/** The board after `event`. Pure: `board` is not modified. */
export function apply(board: Board, event: BoardEvent): Board {
  switch (event.type) {
    case "channel.created":
      return { ...board, channels: [...board.channels, event.channel] };
    case "thread.created":
      return { ...board, threads: [...board.threads, event.thread] };
    case "message.posted":
      return { ...board, messages: [...board.messages, event.message] };
    case "task.created":
      return { ...board, tasks: [...board.tasks, event.task] };
    case "task.updated":
      return { ...board, tasks: board.tasks.map((task) => (task.id === event.task.id ? event.task : task)) };
    case "session.started":
      return { ...board, sessions: [...board.sessions, event.session] };
    case "session.activity":
      return updateSession(board, event.session, (session) => ({
        ...session,
        activity: upsert(session.activity, event.activity),
      }));
    case "session.ended":
      return updateSession(board, event.session, (session) => ({ ...session, endedAt: event.at }));
  }
}

function updateSession(board: Board, id: string, update: (session: Session) => Session): Board {
  return { ...board, sessions: board.sessions.map((session) => (session.id === id ? update(session) : session)) };
}

function upsert(activity: Activity[], entry: Activity): Activity[] {
  return activity.some((existing) => existing.id === entry.id)
    ? activity.map((existing) => (existing.id === entry.id ? entry : existing))
    : [...activity, entry];
}
