import { readFile, rm, writeFile } from "node:fs/promises";

/** Takes the pid file as the server's lock. False when a live server holds it; a stale one is taken over. */
export async function lock(pid: string): Promise<boolean> {
  try {
    await writeFile(pid, String(process.pid), { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (isAlive(Number(await readFile(pid, "utf8")))) return false;
  await rm(pid, { force: true });
  return lock(pid);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
