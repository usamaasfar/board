import { implement } from "@orpc/server";
import { contract } from "../contract/index.ts";
import { type Board, MANAGER } from "./board.ts";

/** The contract, implemented by `board`; `update` applies `board.yaml` again and returns the board's name. */
export function router(board: Board, update: () => Promise<string>) {
  const os = implement(contract);
  return os.router({
    board: os.board.handler(({ signal }) => board.watch(signal)),
    update: os.update.handler(async () => ({ name: await update() })),
    task: {
      show: os.task.show.handler(({ input }) => board.task(input.id)),
      create: os.task.create.handler(({ input }) => board.createTask(input.title, input.description)),
      assign: os.task.assign.handler(({ input }) => board.assignTask(input.id, input.to, input.sandbox, input.thread)),
      move: os.task.move.handler(({ input }) => board.moveTask(input.id, input.status)),
    },
    session: {
      watch: os.session.watch.handler(({ input, signal }) => board.watchSession(input.id, signal)),
      stop: os.session.stop.handler(({ input }) => board.stopSession(input.id)),
    },
    thread: {
      send: os.thread.send.handler(async ({ input }) => ({
        thread: await board.send(MANAGER, input.to, input.text, input.subscribe),
      })),
      watch: os.thread.watch.handler(({ input, signal }) => board.watchThread(input.id, signal)),
      subscribe: os.thread.subscribe.handler(async ({ input }) => ({
        thread: await board.subscribe(input.thread, input.session, input.follow),
      })),
    },
    page: {
      watch: os.page.watch.handler(({ input, signal }) => board.watchPage(input.path, signal)),
      show: os.page.show.handler(({ input }) => board.page(input.path)),
      write: os.page.write.handler(({ input }) => board.writePage(MANAGER, input.path, input.text)),
      delete: os.page.delete.handler(({ input }) => board.deletePage(input.path)),
    },
    sandbox: {
      create: os.sandbox.create.handler(({ input }) => board.createSandbox(input.template)),
      diff: os.sandbox.diff.handler(({ input }) => board.diff(input.id, input.stat)),
      watch: os.sandbox.watch.handler(({ input, signal }) => board.watchSandbox(input.id, input.path, signal)),
      merge: os.sandbox.merge.handler(({ input }) => board.merge(input.id, input.message)),
      pr: os.sandbox.pr.handler(({ input }) => board.pullRequest(input.id, input.title, input.body)),
      stop: os.sandbox.stop.handler(({ input }) => board.stopSandbox(input.id)),
      delete: os.sandbox.delete.handler(({ input }) => board.deleteSandbox(input.id, input.force)),
    },
  });
}
