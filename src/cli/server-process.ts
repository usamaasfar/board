import { mkdir } from "node:fs/promises";
import { paths } from "../paths.ts";

/** Whether a server answers on the socket. */
async function isRunning(root: string): Promise<boolean> {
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

/** Stops the server and waits for it to release the project lock. */
export async function stopServer(root: string): Promise<void> {
  if (!(await isRunning(root))) return;
  const pid = Bun.file(paths(root).pid);
  process.kill(Number(await pid.text()), "SIGTERM");
  for (let tries = 0; tries < 100; tries++) {
    if (!(await pid.exists())) return;
    await Bun.sleep(100);
  }
  throw new Error("The board server did not stop.");
}
