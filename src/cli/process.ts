import { closeSync, openSync } from "node:fs";
import { stat } from "node:fs/promises";
import { boardPaths } from "../config/paths.ts";
import { lockBoard } from "../server/lock.ts";
import { health, post, type Registration } from "./boards.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** This program run again, as `board serve`: from source it is bun and the script, compiled it is the binary. */
const self = () => (process.argv[1]?.endsWith(".ts") ? [process.execPath, process.argv[1]] : [process.execPath]);

/** Runs the Board's process in the background, and waits until it serves. */
export async function launch(reg: Registration): Promise<void> {
  const path = boardPaths(reg.name).log;
  const log = openSync(path, "a");
  const offset = Bun.file(path).size;
  const child = Bun.spawn([...self(), "serve", reg.file, "--port", String(reg.port)], {
    stdin: "ignore",
    stdout: log,
    stderr: log,
    detached: true,
  });
  closeSync(log);
  child.unref();
  for (let waited = 0; !(await health(reg))?.ready; waited += 200) {
    if (child.exitCode !== null) {
      // Show this launch's error at the CLI as well as keeping it in the Board log.
      const file = Bun.file(path);
      const detail = (
        await file
          .slice(Math.max(offset, file.size - 8192))
          .text()
          .catch(() => "")
      ).trim();
      throw new Error(`didn't start.${detail ? `\n${detail}\n` : " "}See ${path}.`);
    }
    if (waited > 60_000) throw new Error(`didn't start. See ${path}.`);
    await sleep(200);
  }
}

/** Asks the Board to stop, and waits until it has. False when it wasn't running. */
export async function halt(reg: Registration): Promise<boolean> {
  const running = !!(await health(reg));
  if (running) await post(reg, "/board/stop");
  const file = boardPaths(reg.name).lock;
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await stat(file);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return running;
      throw error;
    }
    const lock = lockBoard(file, false);
    if (lock) {
      lock.close();
      return running;
    }
    if (Date.now() >= deadline)
      throw new Error(`didn't release its workspace lock within 30 seconds. See ${boardPaths(reg.name).log}.`);
    await sleep(100);
  }
}
