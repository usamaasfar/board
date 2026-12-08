import { mkdir } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { BoardClient } from "./contract/index.ts";
import { paths } from "./paths.ts";

/** A client of the board server at `root`. */
export function connect(root: string): BoardClient {
  const { socket } = paths(root);
  return createORPCClient(
    new RPCLink({
      // The host is ignored: requests go over the unix socket.
      origin: "http://board",
      fetch: (url, init) => fetch(url, { ...init, unix: socket }),
    }),
  );
}

/** Whether a server answers on the socket. */
export async function isRunning(root: string): Promise<boolean> {
  try {
    await fetch("http://board", { unix: paths(root).socket });
    return true;
  } catch {
    return false;
  }
}

/** Starts the server in the background unless it runs, and waits until it answers. */
export async function ensureServer(root: string): Promise<void> {
  if (await isRunning(root)) return;
  const { dir, log } = paths(root);
  await mkdir(dir, { recursive: true });
  Bun.spawn([process.execPath, ...entry(), "serve"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", Bun.file(log), Bun.file(log)],
  }).unref();
  for (let tries = 0; tries < 100; tries++) {
    await Bun.sleep(100);
    if (await isRunning(root)) return;
  }
  throw new Error(`The board server did not start. See ${log}.`);
}

/** How to run this program again: the script when run by `bun`, nothing when compiled into one binary. */
function entry(): string[] {
  const script = Bun.main;
  return script.endsWith(".ts") ? [script] : [];
}
