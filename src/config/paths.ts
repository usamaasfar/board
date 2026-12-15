import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Board's home: `~/.board`, or `BOARD_HOME`, such as the repo's `.board` for `bun dev`, so a development Board runs
 * beside the installed ones. Installation files (`bin/`, `versions/`) live here too; each Board's data lives in
 * `workspaces/<name>/`.
 */
const home = resolve(process.env.BOARD_HOME ?? join(homedir(), ".board"));

/** Where Boards are registered: one folder each, by name. */
export const workspaces = join(home, "workspaces");

/** This installation's ID, which some sign-ins (ChatGPT) need to stay the same. */
export const deviceIdFile = join(home, "device-id");

/** One Board's machine-local files, by its name. Nothing here is shared with another Board. */
export function boardPaths(name: string) {
  const dir = join(workspaces, name);
  return {
    dir,
    /** Its `board.yaml` and port: `{ file, port }`. */
    registration: join(dir, "board.json"),
    /** The private token the CLI and TUI present; rewritten at every start. */
    token: join(dir, "token"),
    /** Held by the one process that runs the Board, for as long as it runs: its storage is that process's alone. */
    lock: join(dir, "lock"),
    /** The running process's id, while it runs. */
    pid: join(dir, "pid"),
    log: join(dir, "board.log"),
    /** Its model and MCP sign-ins. */
    auth: join(dir, "auth.json"),
    /** Board's own data: tasks and pages. */
    data: join(dir, "board.sqlite"),
    /** Pi Durable's storage: rooms, workers and their conversations. */
    durable: join(dir, "durable.sqlite"),
    clones: join(dir, "clones"),
  };
}

export type BoardPaths = ReturnType<typeof boardPaths>;

/** `path` as the developer reads it: `~/code/acme` for a path in their home. */
export const tilde = (path: string) => path.replace(homedir(), "~");

/** Where a Board on `port` serves: on this machine only. */
export const urlOf = (port: number) => `http://127.0.0.1:${port}`;
export const mcpUrlOf = (port: number) => `${urlOf(port)}/mcp`;
