import type { Context } from "@earendil-works/chord/context";
import { implement } from "@orpc/server";
import { contract } from "../contract/index.ts";
import type { Board } from "./board.ts";
import { changes } from "./changes.ts";

/** The contract, implemented by `board`. */
export function router(board: Board, context: Context) {
  const os = implement(contract);
  return os.router({
    board: os.board.handler(({ signal }) => board.watch(signal)),
    task: {
      create: os.task.create.handler(({ input }) => board.createTask(input.title, input.description)),
      assign: os.task.assign.handler(({ input }) => board.assignTask(input.id, input.to)),
      move: os.task.move.handler(({ input }) => board.moveTask(input.id, input.status)),
    },
    session: {
      watch: os.session.watch.handler(async function* ({ input, signal }) {
        const watch = await (await board.conversation(input.id)).watch(context);
        for await (const _ of changes([watch], signal)) yield watch.value;
      }),
    },
  });
}
