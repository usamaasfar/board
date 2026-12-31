import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { boardPaths, urlOf, workspaces } from "../config/paths.ts";
import type { Health } from "../server/serve.ts";

/** A Board this machine knows: its name, its `board.yaml`, and the port its URL keeps. */
export type Registration = { name: string; file: string; port: number };

/** Where new Boards' ports start: each takes the first free one and keeps it. */
const FIRST_PORT = 7373;

/** Every registered Board, by name. */
export async function registrations(): Promise<Registration[]> {
  const names = existsSync(workspaces) ? await readdir(workspaces) : [];
  const found = await Promise.all(names.map((name) => registration(name)));
  return found.filter((reg) => reg !== undefined).sort((a, b) => a.name.localeCompare(b.name));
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

/** The Board `name` names, or the only one registered. */
export async function find(name?: string): Promise<Registration> {
  const all = await registrations();
  const names = all.map((reg) => reg.name).join(", ");
  if (name !== undefined) {
    const found = all.find((reg) => reg.name === name);
    if (!found) throw new Error(`No Board "${name}". Registered: ${names || "none"}.`);
    return found;
  }
  if (all.length === 1 && all[0]) return all[0];
  throw new Error(
    all.length ? `Which Board? Registered: ${names}.` : "No Board is registered. Run board start <path>.",
  );
}

/** A request to the Board's private endpoints, with its token. */
async function call(reg: Registration, method: string, path: string): Promise<Response> {
  const token = (await Bun.file(boardPaths(reg.name).token).text()).trim();
  return fetch(`${urlOf(reg.port)}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  });
}

/** The Board's process, if one answers on its port with its token and name. A stale registration answers nothing. */
export async function health(reg: Registration): Promise<Health | undefined> {
  const response = await call(reg, "GET", "/board").catch(() => undefined);
  if (!response?.ok) return undefined;
  const found = (await response.json()) as Health;
  return found.name === reg.name ? found : undefined;
}

/** Posts to a private endpoint; a plain-text error becomes `{ ok: false, error }` instead of a JSON parse error. */
export async function post(
  reg: Registration,
  path: string,
): Promise<{ ok?: boolean; error?: string; warnings?: string[] }> {
  const response = await call(reg, "POST", path);
  const text = await response.text();
  let body: { ok?: boolean; error?: string; warnings?: string[] } | undefined;
  try {
    body = JSON.parse(text) as { ok?: boolean; error?: string; warnings?: string[] };
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const error = body?.error ?? text.trim();
    return { ok: false, error: error || `HTTP ${response.status}` };
  }
  if (!body) return { ok: false, error: `Unexpected response from ${path}: ${text.trim().slice(0, 200)}` };
  return body;
}

export const target = {
  name: { type: "positional", required: false, description: "A Board's name" },
  all: { type: "boolean", description: "Every Board" },
} as const;

/** Runs `action` on the Board `name` names, or the only one, or with `all` every registered or running Board; prints each result. */
export async function each(
  name: string | undefined,
  all: boolean,
  action: (reg: Registration) => Promise<string>,
  whenAll: () => Promise<Registration[]> = registrations,
): Promise<void> {
  const targets = all ? await whenAll() : [await find(name)];
  for (const reg of targets) {
    try {
      console.log(await action(reg));
    } catch (error) {
      console.error(`${reg.name}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}

/** The Boards whose process is running. */
export async function running(): Promise<Registration[]> {
  const all = await registrations();
  return (await Promise.all(all.map(async (reg) => ((await health(reg)) ? reg : undefined)))).filter(
    (reg) => reg !== undefined,
  );
}

/** The first port from 7373 that no registered Board keeps and nothing listens on. */
export async function freePort(): Promise<number> {
  const taken = new Set((await registrations()).map(({ port }) => port));
  for (let port = FIRST_PORT; ; port++) {
    if (!taken.has(port) && isFree(port)) return port;
  }
}

function isFree(port: number): boolean {
  try {
    Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
}
