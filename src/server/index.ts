import { mkdir, rm } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { paths } from "../paths.ts";
import { Board } from "./board.ts";
import { loadConfig } from "./config.ts";
import { BoardError } from "./errors.ts";
import { lock } from "./lock.ts";
import { loadModels } from "./models.ts";
import { router } from "./router.ts";
import { boardTools } from "./tools.ts";

/** Runs the board server for the project at `root` until the process is told to stop. Only one runs per project. */
export async function serve(root: string): Promise<void> {
  const context = BACKGROUND_CONTEXT;
  const { dir, config: configPath, database, socket, pid } = paths(root);
  const config = await loadConfig(configPath);
  await mkdir(dir, { recursive: true });
  if (!(await lock(pid))) return console.error("A board server already runs for this project.");

  const registry = createRegistry();
  registry.install(createCodingTools());
  const harness = await Harness.open(
    await openNodeSqliteStorage(database),
    {
      models: await loadModels(),
      registry,
      env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? config.cwd }),
      onReport: (report) => console.error(`[${report.kind}]`, report.error),
    },
    context,
  );
  // A storage error ends the Harness; exit, and the next client starts a fresh server.
  void harness.closed.then((end) => end.kind === "failed" && process.exit(1));
  const board = await Board.open(harness, config, context);
  registry.install(boardTools(board));
  harness.resume();

  const handler = new RPCHandler(router(board), {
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

  await rm(socket, { force: true });
  // Watches stay open for as long as the client follows them: `idleTimeout: 0`. Bun honors it on unix sockets too,
  // though its types allow it only with a port.
  // @ts-expect-error
  const server = Bun.serve({
    unix: socket,
    idleTimeout: 0,
    fetch: async (request) => (await handler.handle(request)).response ?? new Response("Not found", { status: 404 }),
  });

  const stop = async () => {
    await server.stop(true);
    await harness.close(context);
    await rm(socket, { force: true });
    await rm(pid, { force: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
