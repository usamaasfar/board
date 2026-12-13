import { mkdir } from "node:fs/promises";
import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { implement, ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { loadConfig, loadEnv } from "../config.ts";
import { contract } from "../contract.ts";
import { home, server } from "../paths.ts";
import { readWorkspaces, writeWorkspaces } from "../workspaces.ts";
import { BoardError } from "./errors.ts";
import { lock } from "./lock.ts";
import { mcpHandler } from "./mcp.ts";
import { Workspace } from "./workspace.ts";

/**
 * Runs board's one server on this machine until it's told to stop: every open workspace, the MCP endpoint coding
 * agents use (`/mcp`), and the API of the CLI and the TUI (`/rpc`), on 127.0.0.1 only. Workspaces that were open when
 * it last stopped open again.
 */
export async function serve(): Promise<void> {
  await mkdir(home.dir, { recursive: true, mode: 0o700 });
  if (!(await lock(home.pid))) throw new Error("A board server already runs on this machine.");

  const open = new Map<string, Workspace>();
  /** Opens or closes workspaces one at a time, and records which are open. */
  let queue: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>) => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };
  const record = async (name: string, file: string, isOpen: boolean) =>
    writeWorkspaces({ ...(await readWorkspaces()), [name]: { file, open: isOpen } });

  const openFile = (file: string) =>
    serially(async () => {
      const config = await loadConfig(file);
      loadEnv(config);
      const known = (await readWorkspaces())[config.name];
      if (known && known.file !== config.file)
        throw new BoardError(`The workspace "${config.name}" is ${known.file}. Rename one of them in board.yaml.`);
      if (!open.has(config.name)) open.set(config.name, await Workspace.open(config));
      await record(config.name, config.file, true);
      return config.name;
    });
  const stop = (name: string) =>
    serially(async () => {
      const workspace = open.get(name);
      if (!workspace) throw new BoardError(`No workspace "${name}" is open.`);
      open.delete(name);
      await workspace.close();
      await record(name, workspace.config.file, false);
    });
  const find = (name: string) => {
    const workspace = open.get(name);
    if (!workspace) throw new BoardError(`No workspace "${name}" is open.`);
    return workspace;
  };

  for (const [name, { file, open: wasOpen }] of Object.entries(await readWorkspaces()))
    if (wasOpen) await openFile(file).catch((error) => console.error(`${name} didn't open: ${error.message}`));

  const os = implement(contract);
  const rpc = new RPCHandler(
    os.router({
      list: os.list.handler(async () =>
        Object.entries(await readWorkspaces()).map(([name, { file }]) => ({ name, file, open: open.has(name) })),
      ),
      open: os.open.handler(({ input }) => openFile(input.file)),
      stop: os.stop.handler(({ input }) => stop(input.workspace)),
      board: os.board.handler(({ input, signal }) => find(input.workspace).watch(signal)),
      session: os.session.handler(async ({ input, signal }) => {
        const workspace = find(input.workspace);
        return workspace.watchConversation(await workspace.conversationOf(input.id), signal);
      }),
      page: os.page.handler(({ input, signal }) => find(input.workspace).watchPage(input.path, signal)),
      sandbox: os.sandbox.handler(({ input, signal }) =>
        find(input.workspace).watchSandbox(input.room, input.path, signal),
      ),
      patch: os.patch.handler(({ input, signal }) => find(input.workspace).watchPatch(input.room, input.path, signal)),
    }),
    {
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
    },
  );
  const mcp = mcpHandler(() => open);

  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: server.port,
    // Watches stay open for as long as a client follows them.
    idleTimeout: 0,
    fetch: async (request) => {
      // A web page can't reach the server through this machine's browser (DNS rebinding).
      const refused =
        hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
        originValidationResponse(request, localhostAllowedOrigins());
      if (refused) return refused;
      const { pathname } = new URL(request.url);
      if (pathname === "/mcp") return mcp.fetch(request);
      const { matched, response } = await rpc.handle(request, { prefix: "/rpc" });
      return matched ? response : new Response("Not found", { status: 404 });
    },
  });
  console.error(`Serving ${server.mcp}`);

  const shutdown = async () => {
    await http.stop(true);
    await Promise.allSettled([...open.values()].map((workspace) => workspace.close()));
    await mcp.close?.();
    await Bun.file(home.pid).delete();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
