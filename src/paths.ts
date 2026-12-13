import { homedir } from "node:os";
import { join, resolve } from "node:path";

const user = join(homedir(), ".board");
const dir = resolve(process.env.BOARD_HOME ?? user);
const port = Number(process.env.BOARD_PORT ?? 7373);

/**
 * Board's home: the one server it runs, the workspaces it serves, and their data under `boards/`. `~/.board` by default;
 * `BOARD_HOME` gives another, such as the repo's `.board` for `bun board`, so a development server runs beside the
 * installed one, on its own `BOARD_PORT`.
 */
export const home = {
  dir,
  pid: join(dir, "server.pid"),
  log: join(dir, "server.log"),
  /** The `board.yaml` of every workspace the server serves. */
  workspaces: join(dir, "workspaces.json"),
  /** Sign-ins are the user's, the same in every home. */
  auth: join(user, "auth.json"),
  /** This installation's ID, which some sign-ins (ChatGPT) need to stay the same. */
  device: join(user, "device-id"),
};

/** Where the server listens: on this machine only. */
export const server = { port, origin: `http://127.0.0.1:${port}`, mcp: `http://127.0.0.1:${port}/mcp` };

/** A workspace's data, by its name: outside its repo, so deleting or moving the repo loses nothing. */
export function workspaceHome(name: string) {
  const dir = join(home.dir, "boards", name);
  return { dir, database: join(dir, "workspace.sqlite"), sandboxes: join(dir, "sandboxes") };
}
