import { existsSync } from "node:fs";
import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import { boardPaths, urlOf, workspaces } from "../config/paths.ts";
import type { Health } from "../server/serve.ts";

/** A Board this machine knows: its name, its `board.yaml`, and the port its URL keeps. */
export type Registration = { name: string; file: string; port: number };

/** Where new Boards' ports start: each takes the first free one, and keeps it. */
const FIRST_PORT = 7373;

/** Every registered Board, by name. */
export async function registrations(): Promise<Registration[]> {
  const names = existsSync(workspaces) ? await readdir(workspaces) : [];
  const found = await Promise.all(names.map((name) => registration(name)));
  return found.filter((reg): reg is Registration => reg !== undefined).sort((a, b) => a.name.localeCompare(b.name));
}

export async function registration(name: string): Promise<Registration | undefined> {
  const file = Bun.file(boardPaths(name).registration);
  if (!(await file.exists())) return undefined;
  const { file: config, port } = (await file.json()) as { file: string; port: number };
  return { name, file: config, port };
}

export async function register({ name, file, port }: Registration): Promise<void> {
  const paths = boardPaths(name);
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  await writeFile(paths.registration, `${JSON.stringify({ file, port }, null, 2)}\n`);
}

/**
 * The Board's process, when one answers on its port with its token and name: a stale registration, a dead process or
 * an unrelated one on the port answers nothing.
 */
export async function health(reg: Registration): Promise<Health | undefined> {
  const response = await call(reg, "GET", "/board").catch(() => undefined);
  if (!response?.ok) return undefined;
  const found = (await response.json()) as Health;
  return found.name === reg.name ? found : undefined;
}

/** A request to the Board's private endpoints, with its token. */
async function call(reg: Registration, method: string, path: string, signal?: AbortSignal): Promise<Response> {
  const token = (await Bun.file(boardPaths(reg.name).token).text()).trim();
  return fetch(`${urlOf(reg.port)}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    signal: signal ?? AbortSignal.timeout(2000),
  });
}

/** Whether nothing listens on `port` on this machine. */
export function isFree(port: number): boolean {
  try {
    Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
}

/** The first free port from 7373 that no other registered Board keeps. */
export async function freePort(): Promise<number> {
  const taken = new Set((await registrations()).map((reg) => reg.port));
  for (let port = FIRST_PORT; port < FIRST_PORT + 1000; port++) if (!taken.has(port) && isFree(port)) return port;
  throw new Error(`No free port from ${FIRST_PORT}. Pass --port.`);
}

/**
 * Starts the Board's process in the background and waits until that process, by its pid, says it's ready. Throws what
 * it logged when it exits first.
 */
export async function launch(reg: Registration): Promise<Health> {
  const paths = boardPaths(reg.name);
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  const log = await open(paths.log, "a");
  const from = (await log.stat()).size;
  try {
    // A compiled board is its own program; from source, it's the script bun runs.
    const self = Bun.main.endsWith(".ts") ? [process.execPath, Bun.main] : [process.execPath];
    const child = Bun.spawn([...self, "serve", reg.file, "--port", String(reg.port)], {
      detached: true,
      stdio: ["ignore", log.fd, log.fd],
    });
    child.unref();
    for (let tries = 0; tries < 1200 && child.exitCode === null; tries++) {
      const found = await health(reg);
      if (found?.pid === child.pid && found.ready) return found;
      await Bun.sleep(100);
    }
    if (child.exitCode === null) child.kill();
    const why = (await Bun.file(paths.log).slice(from).text()).trim();
    throw new Error(why || `${reg.name} didn't start. See ${paths.log}.`);
  } finally {
    await log.close();
  }
}

/** Asks the Board to stop, and waits until its process is gone. False when it wasn't running. */
export async function stop(reg: Registration): Promise<boolean> {
  const running = await health(reg);
  if (!running) return false;
  await call(reg, "POST", "/board/stop");
  for (let tries = 0; tries < 600; tries++) {
    if (!isAlive(running.pid)) return true;
    await Bun.sleep(100);
  }
  throw new Error(`${reg.name} (pid ${running.pid}) didn't stop within a minute. See ${boardPaths(reg.name).log}.`);
}

/** Asks the Board to apply its `board.yaml` again: what changed, or why nothing did. */
export async function reload(
  reg: Registration,
): Promise<{ ok: true; changes: string[] } | { ok: false; error: string }> {
  const response = await call(reg, "POST", "/board/reload", AbortSignal.timeout(60_000));
  return (await response.json()) as { ok: true; changes: string[] } | { ok: false; error: string };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A registered Board by name; fails naming the registered ones. */
export async function find(name: string): Promise<Registration> {
  const reg = await registration(name);
  if (reg) return reg;
  const names = (await registrations()).map((known) => known.name);
  throw new Error(`No Board named "${name}". Registered: ${names.join(", ") || "none; board start <path> adds one"}.`);
}

/** The registered Boards that are running, with their processes. */
export async function running(): Promise<{ reg: Registration; health: Health }[]> {
  const all = await Promise.all((await registrations()).map(async (reg) => ({ reg, health: await health(reg) })));
  return all.filter((entry): entry is { reg: Registration; health: Health } => entry.health !== undefined);
}

/**
 * Runs `work` on each Board `name` names, or on every running Board with `all`, reporting each result on its own:
 * one Board's failure doesn't stop the others. Never infers `all` from a missing name.
 */
export async function each(
  name: string | undefined,
  all: boolean,
  work: (reg: Registration) => Promise<string>,
): Promise<boolean> {
  if (all === (name !== undefined)) {
    console.error(all ? "Give a name or --all, not both." : "Name a Board, or pass --all for every running one.");
    return false;
  }
  const regs = all ? (await running()).map(({ reg }) => reg) : [await find(name ?? "")];
  if (all && !regs.length) console.log("No Board is running.");
  let ok = true;
  for (const reg of regs) {
    try {
      console.log(await work(reg));
    } catch (error) {
      ok = false;
      console.error(`${reg.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return ok;
}

/** Runs a command, a failure said as its message alone: they're the developer's to read, not stack traces. */
export async function reporting(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
