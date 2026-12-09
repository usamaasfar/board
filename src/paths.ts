import { homedir } from "node:os";
import { join } from "node:path";

const dir = process.env.BOARD_HOME ?? join(homedir(), ".board");

/** Board's own directory: the one server this machine runs, and the sign-ins every board shares. */
export const home = {
  dir,
  socket: join(dir, "server.sock"),
  pid: join(dir, "server.pid"),
  log: join(dir, "server.log"),
  /** The `board.yaml` of the running board, or the last one started: what `restart` starts again. */
  current: join(dir, "current"),
  auth: join(dir, "auth.json"),
  /** This installation's ID, which some sign-ins (ChatGPT) need to stay the same. */
  device: join(dir, "device-id"),
};

/** Where a board keeps its state and its sandboxes' clones: `.board/`, next to its `board.yaml`. */
export function project(root: string) {
  const dir = join(root, ".board");
  return { dir, database: join(dir, "board.sqlite"), sandboxes: join(dir, "sandboxes") };
}
