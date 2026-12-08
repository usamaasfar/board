/**
 * The interface between the board server and its clients (the TUI).
 * The server implements it; clients call it and import nothing else from the server.
 *
 * A client loads the board once with `snapshot`, then follows `events` from the snapshot's `seq`.
 * After a disconnect it resumes from the last `seq` it applied, so nothing is missed or applied twice.
 */
import { asyncIteratorObject, oc, type RouterContractClient } from "@orpc/contract";
import * as z from "zod";
import { Board } from "./entities.ts";
import { Sequenced } from "./events.ts";

export * from "./entities.ts";
export * from "./events.ts";

export const contract = {
  /** The whole board, and the `seq` of the last event it includes (0 before any event). */
  snapshot: oc.output(z.object({ board: Board, seq: z.number().int() })),

  /** Every event after `after`, in order: first those already past, then new ones as they happen. Never ends. */
  events: oc.input(z.object({ after: z.number().int() })).output(asyncIteratorObject(Sequenced)),
};

export type BoardClient = RouterContractClient<typeof contract>;
