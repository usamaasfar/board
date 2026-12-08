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

/** A kind of agent, from `board.yaml`. */
export const Worker = z.object({
  name: z.string(),
  role: z.string(),
  /** `provider/model`: `anthropic/claude-opus-5-5`. */
  model: z.string(),
  thinking: Thinking,
  instructions: z.string(),
});
export type Worker = z.infer<typeof Worker>;

/** A task status, from `board.yaml`. */
export const Status = z.object({ name: z.string(), description: z.string() });
export type Status = z.infer<typeof Status>;

export const Task = z.object({
  /** `<prefix>-<n>`, like Linear: the board name's first three letters, `BOA-1` for `board`. */
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.string(),
  /** The session working on it: `frontender·1`. */
  assignee: z.string().optional(),
  /** Epoch ms. */
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof Task>;

/** A running instance of a worker: one Pi Durable conversation. */
export const Session = z.object({
  /** Worker name and instance number: `frontender·1`. Numbers are never reused. */
  id: z.string(),
  worker: z.string(),
  conversation: z.number(),
  /** Epoch ms. */
  startedAt: z.number(),
});
export type Session = z.infer<typeof Session>;

export const Board = z.object({
  name: z.string(),
  statuses: z.array(Status),
  workers: z.array(Worker),
  tasks: z.array(Task),
  sessions: z.array(Session),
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
    create: oc.input(z.object({ title: z.string().min(1), description: z.string().default("") })).output(Task),
    /** Assign to a session (`frontender·1`), or to a worker (`frontender`), which starts a new session. */
    assign: oc.input(z.object({ id: z.string(), to: z.string() })).output(Task),
    move: oc.input(z.object({ id: z.string(), status: z.string() })).output(Task),
  },

  session: {
    /** A session's conversation now, then again after every change. */
    watch: oc.input(id).output(asyncIteratorObject(View)),
  },
};

export type BoardClient = RouterContractClient<typeof contract>;
