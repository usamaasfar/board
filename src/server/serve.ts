import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { type Board, openBoard } from "../board/board.ts";
import { loadConfig, loadEnv } from "../config/load.ts";
import { boardPaths } from "../config/paths.ts";
import { Auth } from "../integrations/auth.ts";
import { loadModels, modelProblems } from "../integrations/models.ts";
import { mcpHandler } from "../mcp/server.ts";
import { type Author, authorNote } from "../shared/author.ts";
import { detail, ndjson } from "./streams.ts";

/** What `GET /board` answers: who this process is, so a caller knows it reached the Board it meant. */
/** `author`: who rooms' commits are by, and whether that's the developer's Git identity; known once the Board is ready. */
export type Health = {
  name: string;
  file: string;
  cwd: string;
  pid: number;
  port: number;
  ready: boolean;
  author?: Author;
};

/**
 * Takes the Board's lock for as long as this process lives, or says another process has it. The lock is an exclusive
 * SQLite transaction on `file`: the system releases it when the process ends, however it ends.
 */
function lockBoard(file: string): Database | undefined {
  const lock = new Database(file);
  try {
    lock.run("PRAGMA locking_mode = EXCLUSIVE");
    lock.run("BEGIN EXCLUSIVE");
    return lock;
  } catch {
    lock.close();
    return undefined;
  }
}

/**
 * Runs one Board in this process until it is told to stop: its MCP endpoint (`/mcp`) and the private endpoints of the
 * CLI and TUI (`/board`), on 127.0.0.1 only. The lock comes first, so a second process for the same Board stops before
 * it writes a file or opens storage. The port is bound and the token written next, so the launcher sees the process
 * start. The Board opens last and resumes its pending work before any tool reaches it.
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
  const health = (): Health => ({
    name: config.name,
    file: config.file,
    cwd: config.cwd,
    pid: process.pid,
    port,
    ready: !!board,
    ...(board && { author: board.author }),
  });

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
      if (request.headers.get("authorization") !== `Bearer ${token}`)
        return new Response("Unauthorized", { status: 401 });

      const ready = board && !stopping ? board : undefined;
      switch (`${request.method} ${url.pathname}`) {
        case "GET /board":
          return Response.json(health());
        case "POST /board/stop":
          setTimeout(() => void shutdown(), 10);
          return Response.json({ stopping: true });
        case "GET /board/overview":
          return ready
            ? ndjson((signal) => ready.watch(signal))
            : new Response("The Board isn't ready.", { status: 503 });
        case "GET /board/detail":
          return ready
            ? ndjson((signal) => detail(ready, url.searchParams, signal))
            : new Response("The Board isn't ready.", { status: 503 });
        case "POST /board/reload": {
          if (!board || stopping) return new Response("The Board isn't ready.", { status: 503 });
          try {
            await board.reload(await loadConfig(config.file));
            return Response.json({ ok: true });
          } catch (error) {
            return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }
      return new Response("Not found", { status: 404 });
    },
  });

  async function shutdown(code = 0): Promise<void> {
    if (stopping) return;
    stopping = true;
    await http.stop();
    await board?.close();
    await Promise.all([paths.token, paths.pid].map((file) => rm(file, { force: true })));
    lock?.close();
    process.exit(code);
  }
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await writeFile(paths.token, token, { mode: 0o600 });
  await writeFile(paths.pid, String(process.pid));

  const auth = new Auth(paths.auth);
  const models = loadModels(auth);
  const problems = await modelProblems(models, [config.manager, ...config.workers]);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    await shutdown(1);
  }
  try {
    board = await openBoard(config, paths, models, auth);
    if (!board.author.fromGit) console.error(`Room commits: ${authorNote(board.author, config.cwd)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    await shutdown(1);
  }
}
