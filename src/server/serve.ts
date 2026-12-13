import { Database, SQLiteError } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { Board } from "../board/board.ts";
import { loadConfig, loadEnv } from "../config/config.ts";
import { boardPaths, mcpUrlOf } from "../config/paths.ts";
import { mcpHandler } from "../mcp/server.ts";
import { detail, ndjson } from "./streams.ts";

/** What `GET /board` answers: who this process is, so a caller knows it reached the Board it meant. */
export type Health = { name: string; file: string; pid: number; port: number; ready: boolean };

/**
 * Runs one Board in this process until it's told to stop: its MCP endpoint (`/mcp`), and the private endpoints of the
 * CLI and TUI (`/board`), on 127.0.0.1 only. The process takes the Board's lock before anything else, so a second
 * process for the same Board, on any port, stops before it writes a file or opens storage. The port is bound and the
 * token written next, so the launcher sees the process start; the Board opens last, resuming its pending work before
 * any client is served.
 */
export async function serve(path: string, port: number): Promise<void> {
  const config = await loadConfig(path);
  loadEnv(config);
  const paths = boardPaths(config.name);
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  const lock = lockBoard(paths.lock);
  if (!lock) {
    console.error(`${config.name} already runs in another process.`);
    process.exit(1);
  }
  const token = randomUUID();
  let board: Board | undefined;
  let stopping = false;
  const mcp = mcpHandler(() => (stopping ? undefined : board));

  const authorized = (request: Request) => request.headers.get("authorization") === `Bearer ${token}`;
  const health = (): Health => ({ name: config.name, file: config.file, pid: process.pid, port, ready: !!board });

  const http = Bun.serve({
    hostname: "127.0.0.1",
    port,
    // Streams stay open for as long as the TUI follows them.
    idleTimeout: 0,
    fetch: async (request) => {
      // A web page can't reach the Board through this machine's browser (DNS rebinding).
      const refused =
        hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
        originValidationResponse(request, localhostAllowedOrigins());
      if (refused) return refused;
      const url = new URL(request.url);
      if (url.pathname === "/mcp") return mcp.fetch(request);
      if (!url.pathname.startsWith("/board")) return new Response("Not found", { status: 404 });
      // A port number isn't authorization: the CLI and TUI read the token from the Board's private folder.
      if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
      if (url.pathname === "/board") return Response.json(health());
      if (!board || stopping) return new Response("The Board isn't ready.", { status: 503 });
      const open = board;
      switch (`${request.method} ${url.pathname}`) {
        case "POST /board/stop":
          setTimeout(shutdown, 10);
          return Response.json({ stopping: true });
        case "POST /board/reload":
          try {
            const changes = await open.reload(await loadConfig(config.file));
            return Response.json({ ok: true, changes });
          } catch (error) {
            return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) });
          }
        case "GET /board/overview":
          return ndjson((signal) => open.overview.watch(signal));
        case "GET /board/detail":
          return ndjson((signal) => detail(open, url.searchParams, signal));
      }
      return new Response("Not found", { status: 404 });
    },
  });
  await writeFile(paths.token, token, { mode: 0o600 });
  await writeFile(paths.pid, String(process.pid));
  console.error(`${config.name}: serving ${mcpUrlOf(port)}`);

  /** Stops taking work, closes the Harness (pending work stays pending), and exits. */
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.error(`${config.name}: stopping`);
    await http.stop(true);
    await board?.close().catch((error) => console.error(error));
    await mcp.close?.();
    await rm(paths.pid, { force: true });
    lock.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    board = await Board.open(config, paths);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    await http.stop(true);
    await rm(paths.pid, { force: true });
    process.exit(1);
  }
  console.error(`${config.name}: ready`);
}

/**
 * The Board's lock: an exclusive SQLite lock on its lock file, held open for the process's lifetime and released by
 * the system when the process ends, however it ends. Undefined when another process holds it.
 */
function lockBoard(file: string): Database | undefined {
  const lock = new Database(file);
  lock.exec("PRAGMA locking_mode = EXCLUSIVE");
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return undefined;
    throw error;
  }
}
