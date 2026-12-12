import { ORPCError } from "@orpc/client";
import { connect } from "../client.ts";
import type { BoardClient } from "../contract/index.ts";
import { isRunning } from "./server-process.ts";

/** A client of the running board. Without one, or when a call fails, prints why and exits. */
export async function client(): Promise<BoardClient> {
  if (!(await isRunning())) {
    console.error("No board runs. Start one with `board start [path]`.");
    process.exit(1);
  }
  return connect({
    interceptors: [
      async ({ next }) => {
        try {
          return await next();
        } catch (error) {
          if (!(error instanceof ORPCError)) throw error;
          console.error(error.message);
          process.exit(1);
        }
      },
    ],
  });
}
