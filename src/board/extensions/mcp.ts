import { defineExtension, defineTool, type Extension, type Registry } from "@earendil-works/pi-durable";
import {
  createMcpToolName,
  limitMcpContent,
  type McpClient,
  mcpNamespace,
  normalizeMcpInputSchema,
  toMcpModelContent,
} from "@earendil-works/pi-mcp";
import type { Schema } from "@earendil-works/pi-schema";
import type { McpServer } from "../../config/schema.ts";
import type { Auth } from "../../integrations/auth.ts";
import { connectMcp, type McpConnection } from "../../integrations/mcp.ts";

/** The extension of an MCP server, named like its tools' prefix: `mcp__context7`. */
export const mcpExtensionName = (server: string) => mcpNamespace(server);

type Connection = McpConnection & { url: string; extension: Extension };

/**
 * The MCP servers `board.yaml` gives workers: a client of each, and its tools as the extension `mcp__<server>`, installed
 * in the registry. A worker's conversations add the extensions of its servers.
 */
export class McpServers {
  private constructor(
    private readonly auth: Auth,
    private readonly registry: Registry,
    private connections: Map<string, Connection>,
  ) {}

  /** Connects to every server and installs its tools; throws what keeps one from connecting, with none left open. */
  static async connect(servers: McpServer[], auth: Auth, registry: Registry): Promise<McpServers> {
    const connections = await connectAll(servers, auth);
    try {
      for (const { extension } of connections.values()) registry.install(extension);
    } catch (error) {
      await closeAll(connections.values());
      throw error;
    }
    return new McpServers(auth, registry, connections);
  }

  /**
   * Connects to the servers `servers` adds or changes, then swaps them in: a failure changes nothing. A server that's
   * gone is disconnected and its tools uninstalled.
   */
  async update(servers: McpServer[]): Promise<void> {
    const kept = new Map(
      [...this.connections].filter(([name, { url }]) => servers.some((s) => s.name === name && s.url === url)),
    );
    const added = await connectAll(
      servers.filter((server) => !kept.has(server.name)),
      this.auth,
    );
    // Installing an extension by an installed name replaces it; one that fails puts back what was there.
    const installed: [string, Extension][] = [];
    try {
      for (const [name, { extension }] of added) {
        this.registry.install(extension);
        installed.push([name, extension]);
      }
    } catch (error) {
      for (const [name, extension] of installed) {
        const previous = this.connections.get(name);
        if (previous) this.registry.install(previous.extension);
        else this.registry.uninstall(extension);
      }
      await closeAll(added.values());
      throw error;
    }
    const ended: Connection[] = [];
    for (const [name, connection] of this.connections) {
      if (kept.has(name)) continue;
      if (!added.has(name)) this.registry.uninstall(connection.extension);
      ended.push(connection);
    }
    this.connections = new Map([...kept, ...added]);
    await closeAll(ended);
  }

  async close(): Promise<void> {
    const connections = [...this.connections.values()];
    this.connections = new Map();
    await closeAll(connections);
  }
}

/** Closes every connection, each awaiting its token refresh first; one failure does not keep the rest open. */
async function closeAll(connections: Iterable<McpConnection>): Promise<void> {
  await Promise.allSettled([...connections].map((connection) => connection.close()));
}

/** Connects to every server; closes those connected when one fails, and throws its error. */
async function connectAll(servers: McpServer[], auth: Auth): Promise<Map<string, Connection>> {
  const connections = new Map<string, Connection>();
  try {
    for (const server of servers) {
      const connection = await connectMcp(server, auth);
      const extension = await mcpExtension(server.name, connection.client).catch(async (error) => {
        await connection.close().catch(() => {});
        throw error;
      });
      connections.set(server.name, { ...connection, url: server.url, extension });
    }
  } catch (error) {
    await closeAll(connections.values());
    throw error;
  }
  return connections;
}

/** An MCP server's tools, named `mcp__<server>__<tool>` and called over `client`. */
async function mcpExtension(server: string, client: McpClient): Promise<Extension> {
  const tools = await client.listTools();
  // Sanitizing maps some tool names to one (`a-b` and `a_b`); the later ones get a hash suffix instead of colliding.
  const names = new Set<string>();
  return defineExtension({
    name: mcpExtensionName(server),
    tools: tools.map((tool) => {
      const name = createMcpToolName(server, tool.name, (candidate) => names.has(candidate));
      names.add(name);
      return defineTool({
        name,
        description: tool.description ?? tool.title ?? tool.name,
        // Plain JSON Schema from the server; the model fills it, and the server checks the arguments.
        parameters: normalizeMcpInputSchema(tool.inputSchema) as Schema<Record<string, unknown>>,
        execute: async (args, _api, context) => {
          const result = await client.callTool(tool.name, args, { signal: context.abortSignal });
          const { content } = await limitMcpContent(await toMcpModelContent(server, result));
          return { output: content, isError: result.isError === true };
        },
      });
    }),
  });
}
