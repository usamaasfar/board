import { implement } from "@orpc/server";
import { contract } from "../contract/index.ts";
import { MANAGER } from "../events.ts";
import type { Board } from "./board.ts";

/** The contract, implemented by `board`; `reload` applies `board.yaml` again and returns the board's name. */
export function router(board: Board, reload: () => Promise<string>) {
  const os = implement(contract);
  return os.router({
    board: os.board.handler(({ signal }) => board.watch(signal)),
    reload: os.reload.handler(async () => ({ name: await reload() })),
    task: {
      show: os.task.show.handler(({ input }) => board.task(input.id)),
      create: os.task.create.handler(({ input }) =>
        board.createTask(input.title, input.description, input.status, input.labels),
      ),
      update: os.task.update.handler(({ input: { id, ...change } }) => board.updateTask(id, change)),
      delete: os.task.delete.handler(({ input }) => board.deleteTasks(input.ids)),
      assign: os.task.assign.handler(({ input }) => board.assignTask(input.id, input.sessions, input.thread)),
      unassign: os.task.unassign.handler(({ input }) => board.unassignTask(input.id, input.from)),
    },
    session: {
      create: os.session.create.handler(({ input }) => board.createSession(input.agent, input.sandbox)),
      watch: os.session.watch.handler(({ input, signal }) => board.watchSession(input.id, signal)),
      show: os.session.show.handler(({ input }) => board.sessionPage(input.id, input.page)),
      stop: os.session.stop.handler(({ input }) => board.stopSession(input.id)),
      resume: os.session.resume.handler(({ input }) => board.resumeSession(input.id)),
      delete: os.session.delete.handler(() => board.deleteSession()),
    },
    thread: {
      create: os.thread.create.handler(async ({ input }) => ({
        thread: await board.createThread(input.channel, input.text, input.members),
      })),
      send: os.thread.send.handler(async ({ input }) => ({
        thread: await board.send(MANAGER, input.thread, input.text),
      })),
      show: os.thread.show.handler(({ input }) => board.messages(input.id, input.page)),
      search: os.thread.search.handler(({ input }) => board.search(input.query, input.threads, input.mentioning)),
      watch: os.thread.watch.handler(({ input, signal }) => board.watchThread(input.id, signal)),
      assign: os.thread.assign.handler(({ input }) => board.assignThread(input.id, input.sessions)),
      unassign: os.thread.unassign.handler(({ input }) => board.unassignThread(input.id, input.sessions)),
      delete: os.thread.delete.handler(({ input }) => board.deleteThread(input.id)),
    },
    page: {
      watch: os.page.watch.handler(({ input, signal }) => board.watchPage(input.path, signal)),
      show: os.page.show.handler(({ input }) => board.page(input.path)),
      write: os.page.write.handler(({ input }) => board.writePage(MANAGER, input.path, input.text)),
      import: os.page.import.handler(({ input }) => board.importPages(MANAGER, input.pages)),
      export: os.page.export.handler(({ input }) => board.exportPages(input.path)),
      edit: os.page.edit.handler(({ input }) => board.editPage(MANAGER, input.path, input.edits)),
      search: os.page.search.handler(({ input }) => board.searchPages(input.query, input.under)),
      delete: os.page.delete.handler(({ input }) => board.deletePage(input.path)),
    },
    sandbox: {
      create: os.sandbox.create.handler(({ input }) => board.createSandbox(input.template)),
      diff: os.sandbox.diff.handler(({ input }) => board.diff(input.id, input.paths, input.stat)),
      exec: os.sandbox.exec.handler(({ input, signal }) => board.exec(input.id, input.command, signal)),
      watch: os.sandbox.watch.handler(({ input, signal }) => board.watchSandbox(input.id, input.path, signal)),
      pull: os.sandbox.pull.handler(({ input }) => board.pull(input.id)),
      push: os.sandbox.push.handler(({ input }) => board.push(input.id)),
      stop: os.sandbox.stop.handler(({ input }) => board.stopSandbox(input.id)),
      delete: os.sandbox.delete.handler(({ input }) => board.deleteSandbox(input.id, input.force)),
    },
  });
}
