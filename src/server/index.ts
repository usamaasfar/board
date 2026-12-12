import { mkdir, realpath, rm } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { McpClient } from "@earendil-works/pi-mcp";
import { ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { type Config, ConfigError, loadConfig, loadEnv, type McpServer } from "../config.ts";
import { connectMcp } from "../mcp.ts";
import { loadModels, modelProblems } from "../models.ts";
import { SKILLS_EXTENSION } from "../pages.ts";
import { home } from "../paths.ts";
import { Board } from "./board.ts";
import { BoardError } from "./errors.ts";
import { boardExtension } from "./extensions/board.ts";
import { MANAGER_EXTENSION, managerTools } from "./extensions/manager.ts";
import { isMcpExtension, mcpExtension } from "./extensions/mcp.ts";
import { pageTools } from "./extensions/pages.ts";
import { skillTools } from "./extensions/skills.ts";
import { Live } from "./live.ts";
import { lock } from "./lock.ts";
import { router } from "./router.ts";
import { Vms } from "./sandbox.ts";
import { SandboxEnv } from "./sandbox-env.ts";
import { claim } from "./storage.ts";

/**
 * Runs the board of `file` until the process is told to stop. One server runs per machine. It never asks for anything:
 * `board start` signs in first, and the server exits with every problem it finds instead.
 */
export async function serve(file: string): Promise<void> {
  const context = BACKGROUND_CONTEXT;
  const config = await loadConfig(file);
  const models = loadModels();
  const registry = createRegistry();
  const clients = new Map<string, { url: string; client: McpClient }>();

  /** Connects the MCP servers not connected yet (or at a new URL) and installs their tools. Returns what failed. */
  const connect = async (servers: McpServer[]) => {
    const problems: string[] = [];
    for (const server of servers) {
      if (clients.get(server.name)?.url === server.url) continue;
      try {
        const client = await connectMcp(server);
        registry.install(await mcpExtension(server, client));
        await clients.get(server.name)?.client.close();
        clients.set(server.name, { url: server.url, client });
      } catch (error) {
        problems.push(`${server.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return problems;
  };
  /** What keeps `config` from running here: its models' sign-ins and its MCP servers. */
  const check = async (config: Config) => {
    loadEnv(config);
    return [...(await modelProblems(models, config.agents)), ...(await connect(config.mcp))];
  };

  const problems = await check(config);
  if (problems.length) throw new Error(problems.join("\n"));

  await mkdir(home.dir, { recursive: true, mode: 0o700 });
  if (!(await lock(home.pid))) throw new Error("A board server already runs on this machine.");
  const data = await claim(config);
  await Bun.write(home.current, JSON.stringify({ name: config.name, file: config.file }));

  registry.install(createCodingTools());
  const live = new Live(config);
  const vms = new Vms(data.dir, () => live.value.templates);
  // Set before the Harness resumes, which is before any run asks for an environment.
  let opened: Board | undefined;
  const harness = await Harness.open(
    await openNodeSqliteStorage(data.database),
    {
      models,
      registry,
      // Sessions get MCP, skill and manager tools only as their agent has them (`Board.addSession`).
      settings: () => ({
        extensions: registry
          .snapshot()
          .installed()
          .filter(
            (extension) =>
              !isMcpExtension(extension) && extension.name !== SKILLS_EXTENSION && extension.name !== MANAGER_EXTENSION,
          ),
      }),
      // A session's sandbox; only sessions from before sandboxes have none, and with it no coding tools.
      env: async ({ conversationId }) => {
        const sandbox = await opened?.sandboxOf(conversationId);
        return sandbox && new SandboxEnv(sandbox, () => vms.vm(sandbox));
      },
      onReport: (report) => console.error(`[${report.kind}]`, report.error),
    },
    context,
  );
  // A storage error ends the Harness; exit, and the next `board start` starts a fresh server.
  void harness.closed.then((end) => end.kind === "failed" && process.exit(1));
  const board = await Board.open(harness, live, vms, context);
  opened = board;
  if (data.moved) {
    // The clones moved, so their VMs, which mount them where they were, go; the next command starts new ones.
    const old = new Vms(config.root, () => []);
    for (const sandbox of await board.moveSandboxes(await realpath(data.sandboxes))) await old.remove(sandbox);
    console.error(`Moved this board's data from ${data.moved} to ${data.dir}.`);
  }
  registry.install(boardExtension(board));
  registry.install(managerTools(board));
  registry.install(pageTools(board));
  registry.install(skillTools(board));
  harness.resume();

  // `board reload`: `board.yaml` read again and used from now on; any problem leaves the board as it was.
  const reload = async () => {
    const unchanged = (problems: string[]) =>
      new BoardError([...problems, "Nothing changed: the board runs on its old board.yaml."].join("\n"));
    const next = await loadConfig(live.value.file).catch((error) => {
      throw error instanceof ConfigError ? unchanged(error.problems) : error;
    });
    // The name says where its data is: renaming is moving `boards/<name>`, with the board stopped.
    if (next.name !== live.value.name) throw unchanged([`name: a running board keeps its name (${live.value.name}).`]);
    const problems = await check(next);
    if (problems.length) throw unchanged(problems);
    live.set(next);
    return next.name;
  };

  const handler = new RPCHandler(router(board, reload), {
    interceptors: [
      async ({ next }) => {
        try {
          return await next();
        } catch (error) {
          if (error instanceof BoardError) throw new ORPCError("BAD_REQUEST", { message: error.message });
          console.error(error);
          throw error;
        }
      },
    ],
  });

  await rm(home.socket, { force: true });
  // Watches stay open for as long as the client follows them: `idleTimeout: 0`. Bun honors it on unix sockets too,
  // though its types allow it only with a port.
  // @ts-expect-error
  const server = Bun.serve({
    unix: home.socket,
    idleTimeout: 0,
    fetch: async (request) => (await handler.handle(request)).response ?? new Response("Not found", { status: 404 }),
  });
  console.error(`Serving ${config.file}`);

  const stop = async () => {
    await server.stop(true);
    await harness.close(context);
    await Promise.allSettled([...clients.values()].map(({ client }) => client.close()));
    await rm(home.socket, { force: true });
    await rm(home.pid, { force: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
