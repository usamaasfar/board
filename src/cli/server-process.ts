import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import { home } from "../paths.ts";

/** Whether a server answers on the socket. */
export async function isRunning(): Promise<boolean> {
  try {
    await fetch("http://board", { unix: home.socket });
    return true;
  } catch {
    return false;
  }
}

/** A board the server runs or ran: its name, and its `board.yaml`. */
export interface Current {
  name: string;
  file: string;
}

/** The running board, if one runs. */
export async function runningBoard(): Promise<Current | undefined> {
  return (await isRunning()) ? lastBoard() : undefined;
}

/** The last board started, running or not. */
export async function lastBoard(): Promise<Current | undefined> {
  const file = Bun.file(home.current);
  return (await file.exists()) ? file.json() : undefined;
}

/**
 * Starts the server for `file` in the background and waits until it answers. When it exits first, throws with what it
 * logged on the way out: its `board.yaml`, a sign-in or an MCP server failed.
 */
export async function launch(file: string): Promise<void> {
  await mkdir(home.dir, { recursive: true, mode: 0o700 });
  const log = await open(home.log, "a");
  const from = (await log.stat()).size;
  try {
    const server = Bun.spawn([process.execPath, ...entry(), "serve", file], {
      cwd: dirname(file),
      detached: true,
      stdio: ["ignore", log.fd, log.fd],
    });
    server.unref();
    for (let tries = 0; tries < 300 && server.exitCode === null; tries++) {
      if (await isRunning()) return;
      await Bun.sleep(100);
    }
    if (server.exitCode === null) server.kill();
    const why = (await Bun.file(home.log).slice(from).text()).trim();
    throw new Error(why || `The server didn't start. See ${home.log}.`);
  } finally {
    await log.close();
  }
}

/** Stops the running server and waits for it to exit. False when none runs. */
export async function stop(): Promise<boolean> {
  if (!(await isRunning())) return false;
  const pid = Number(await Bun.file(home.pid).text());
  process.kill(pid, "SIGTERM");
  for (let tries = 0; tries < 100; tries++) {
    if (!isAlive(pid)) return true;
    await Bun.sleep(100);
  }
  throw new Error("The board server didn't stop.");
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** How to run this program again: the script when run by `bun`, nothing when compiled into one binary. */
function entry(): string[] {
  return Bun.main.endsWith(".ts") ? [Bun.main] : [];
}
