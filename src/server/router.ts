import { implement } from "@orpc/server";
import { contract } from "../contract/index.ts";
import { type Board, CAPTAIN } from "./board.ts";

/** The contract, implemented by `board`. */
export function router(board: Board) {
  const os = implement(contract);
  return os.router({
    board: os.board.handler(({ signal }) => board.watch(signal)),
    task: {
      show: os.task.show.handler(({ input }) => board.task(input.id)),
      create: os.task.create.handler(({ input }) => board.createTask(input.title, input.description)),
      assign: os.task.assign.handler(({ input }) => board.assignTask(input.id, input.to, input.ws, input.thread)),
      move: os.task.move.handler(({ input }) => board.moveTask(input.id, input.status)),
    },
    session: {
      watch: os.session.watch.handler(({ input, signal }) => board.watchSession(input.id, signal)),
      stop: os.session.stop.handler(({ input }) => board.stopSession(input.id)),
    },
    thread: {
      send: os.thread.send.handler(async ({ input }) => ({
        thread: await board.send(CAPTAIN, input.to, input.text, input.subscribe),
      })),
      watch: os.thread.watch.handler(({ input, signal }) => board.watchThread(input.id, signal)),
      subscribe: os.thread.subscribe.handler(async ({ input }) => ({
        thread: await board.subscribe(input.thread, input.session, input.follow),
      })),
    },
    ws: {
      diff: os.ws.diff.handler(({ input }) => board.diff(input.id, input.stat)),
      merge: os.ws.merge.handler(({ input }) => board.merge(input.id, input.message)),
      rm: os.ws.rm.handler(({ input }) => board.removeWorkspace(input.id, input.force)),
    },
  });
}
