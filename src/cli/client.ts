import { ORPCError } from "@orpc/client";
import { connect } from "../client.ts";
import type { Board, BoardClient } from "../contract/index.ts";
import { ensureServer } from "./server-process.ts";

/** A client of this project's board server, started if needed. A call that fails prints why and exits. */
export async function client(): Promise<BoardClient> {
  const root = process.cwd();
  await ensureServer(root);
  return connect(root, {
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

/** The board as it is now: the first value of its watch. */
export async function snapshot(client: BoardClient): Promise<Board> {
  for await (const board of await client.board()) return board;
  throw new Error("The board server sent no board.");
}
