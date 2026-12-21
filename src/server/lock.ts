import { Database } from "bun:sqlite";

/** Acquire the same exclusive workspace lock as the server. Busy is distinct from an invalid lock. */
export function lockBoard(file: string, create = true): Database | undefined {
  const lock = new Database(file, { create });
  try {
    lock.run("PRAGMA locking_mode = EXCLUSIVE");
    lock.run("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof Error && "code" in error && error.code === "SQLITE_BUSY") return undefined;
    throw error;
  }
}
