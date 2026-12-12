import { implement } from "@orpc/server";
import { contract } from "../contract/index.ts";
import type { Board } from "./board.ts";

/** The contract, implemented by `board`; `reload` applies `board.yaml` again and returns the board's name. */
export function router(board: Board, reload: () => Promise<string>) {
  const os = implement(contract);
  return os.router({
    board: os.board.handler(({ signal }) => board.watch(signal)),
    reload: os.reload.handler(async () => ({ name: await reload() })),
    session: {
      watch: os.session.watch.handler(({ input, signal }) => board.watchSession(input.id, signal)),
    },
    page: {
      watch: os.page.watch.handler(({ input, signal }) => board.watchPage(input.path, signal)),
    },
    sandbox: {
      create: os.sandbox.create.handler(({ input }) => board.startWork(input.text)),
      send: os.sandbox.send.handler(({ input }) => board.send(input.id, input.text)),
      read: os.sandbox.read.handler(({ input }) => board.read(input.id)),
      delete: os.sandbox.delete.handler(({ input }) => board.deleteSandbox(input.id)),
    },
  });
}
