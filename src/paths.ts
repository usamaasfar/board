import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const user = join(homedir(), ".board");
const dir = resolve(process.env.BOARD_HOME ?? user);

/**
 * Board's home: the one server it runs, and every board's data under `boards/`. `~/.board` by default; `BOARD_HOME`
 * gives another, such as the repo's `.board` for `bun board`, so a development server runs beside the installed one.
 */
export const home = {
  dir,
  socket: join(dir, "server.sock"),
  pid: join(dir, "server.pid"),
  log: join(dir, "server.log"),
  /** The running board, or the last one started: its name and `board.yaml`, what `restart` starts again. */
  current: join(dir, "current.json"),
  /** Sign-ins are the user's, the same in every home. */
  auth: join(user, "auth.json"),
  /** This installation's ID, which some sign-ins (ChatGPT) need to stay the same. */
  device: join(user, "device-id"),
};

/**
 * A board's data, by its name: outside its repo, so deleting or moving the repo loses nothing, and the same
 * `board.yaml` cloned anywhere finds it again.
 */
export function boardHome(name: string) {
  const dir = join(home.dir, "boards", name);
  return {
    dir,
    database: join(dir, "board.sqlite"),
    sandboxes: join(dir, "sandboxes"),
    /** The `board.yaml` it was last started from: another with the same name is refused while that one exists. */
    source: join(dir, "source"),
  };
}

/**
 * The other `board.yaml` that holds the name `name`, if one does and still exists. One that's gone (a moved, renamed or
 * deleted repo) leaves the name, and its data, to the next board that takes it.
 */
export function nameTakenBy(name: string, file: string): string | undefined {
  let owner: string;
  try {
    owner = readFileSync(boardHome(name).source, "utf8");
  } catch {
    return undefined;
  }
  return owner !== file && existsSync(owner) ? owner : undefined;
}

/** Why a board can't take a name another holds. */
export const taken = (name: string, owner: string) =>
  `The board ${owner} is named "${name}" too. Rename one of them in board.yaml.`;
