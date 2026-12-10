import { existsSync } from "node:fs";
import { cp, mkdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { boardHome, nameTakenBy, taken } from "../paths.ts";
import { BoardError } from "./errors.ts";

/** What a board kept in `.board/` next to its `board.yaml`, before its data moved out of the repo. */
const OLD = ["board.sqlite", "board.sqlite-wal", "board.sqlite-shm", "sandboxes"];

/**
 * The board's data, by its name, ready to open. Another `board.yaml` with the same name is refused while it still
 * exists; one that's gone (a moved, renamed or deleted repo) leaves its data to this one. Data a board kept in its
 * repo (`.board/`) moves here on its first start; `moved` says from where.
 */
export async function claim(config: Config): Promise<ReturnType<typeof boardHome> & { moved?: string }> {
  const data = boardHome(config.name);
  const owner = nameTakenBy(config.name, config.file);
  if (owner) throw new BoardError(taken(config.name, owner));
  await mkdir(data.dir, { recursive: true });
  const old = join(config.root, ".board");
  const moved = !existsSync(data.database) && existsSync(join(old, OLD[0] as string)) ? old : undefined;
  if (moved) {
    for (const name of OLD) if (existsSync(join(old, name))) await move(join(old, name), join(data.dir, name));
    await rmdir(old).catch(() => {});
  }
  await mkdir(data.sandboxes, { recursive: true });
  await writeFile(data.source, config.file);
  return { ...data, moved };
}

/** `rename`, or a copy then a delete when the two are on different disks. */
async function move(from: string, to: string): Promise<void> {
  await rename(from, to).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true });
  });
}
