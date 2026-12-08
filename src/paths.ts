import { join } from "node:path";

/** Where a board keeps its config, state, socket, log and worktrees, all next to its `board.yaml`. */
export function paths(root: string) {
  const dir = join(root, ".board");
  return {
    dir,
    config: join(root, "board.yaml"),
    database: join(dir, "board.sqlite"),
    socket: join(dir, "server.sock"),
    log: join(dir, "server.log"),
    pid: join(dir, "server.pid"),
    worktrees: join(dir, "worktrees"),
  };
}
