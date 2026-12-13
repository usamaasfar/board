import { mkdir, open } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { Client } from "../contract.ts";
import { home, server } from "../paths.ts";

/** A client of the server on this machine. */
export const client: Client = createORPCClient(new RPCLink({ origin: server.origin, url: "/rpc" }));

/** Whether the server answers. */
async function isRunning(): Promise<boolean> {
  return fetch(server.origin).then(
    () => true,
    () => false,
  );
}

/** Starts the server in the background, unless it runs, and waits until it answers; throws what it logged when it exits. */
export async function ensureServer(): Promise<void> {
  if (await isRunning()) return;
  await mkdir(home.dir, { recursive: true, mode: 0o700 });
  const log = await open(home.log, "a");
  const from = (await log.stat()).size;
  try {
    // A compiled board is its own program; from source, it's the script run by bun.
    const self = Bun.main.endsWith(".ts") ? [process.execPath, Bun.main] : [process.execPath];
    const child = Bun.spawn([...self, "serve"], { detached: true, stdio: ["ignore", log.fd, log.fd] });
    child.unref();
    for (let tries = 0; tries < 300 && child.exitCode === null; tries++) {
      if (await isRunning()) return;
      await Bun.sleep(100);
    }
    if (child.exitCode === null) child.kill();
    const why = (await Bun.file(home.log).slice(from).text()).trim();
    throw new Error(why || `The server didn't start. See ${home.log}.`);
  } finally {
    await log.close();
  }
}

/** Stops the server, with every workspace, and waits for it to exit. False when none runs. */
export async function stopServer(): Promise<boolean> {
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
