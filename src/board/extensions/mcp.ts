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
import type { McpServer } from "../../config/config.ts";
import type { Auth } from "../../integrations/auth.ts";
import { connectMcp } from "../../integrations/mcp.ts";

/** The extension of an MCP server, named like its tools' prefix: `mcp__context7`. */
export const mcpExtensionName = (server: string) => mcpNamespace(server);

type Connection = { url: string; client: McpClient; extension: Extension };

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
    for (const { extension } of connections.values()) registry.install(extension);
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
      await Promise.allSettled([...added.values()].map(({ client }) => client.close()));
      throw error;
    }
    for (const [name, { client, extension }] of this.connections) {
      if (kept.has(name)) continue;
      if (!added.has(name)) this.registry.uninstall(extension);
      void client.close();
    }
    this.connections = new Map([...kept, ...added]);
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.connections.values()].map(({ client }) => client.close()));
  }
}

/** Connects to every server; closes those connected when one fails, and throws its error. */
async function connectAll(servers: McpServer[], auth: Auth): Promise<Map<string, Connection>> {
  const connections = new Map<string, Connection>();
  try {
    for (const server of servers) {
      const client = await connectMcp(server, auth);
      const extension = await mcpExtension(server.name, client).catch(async (error) => {
        await client.close();
        throw error;
      });
      connections.set(server.name, { url: server.url, client, extension });
    }
  } catch (error) {
    await Promise.allSettled([...connections.values()].map(({ client }) => client.close()));
    throw error;
  }
  return connections;
}

/** An MCP server's tools, named `mcp__<server>__<tool>` and called over `client`. */
async function mcpExtension(server: string, client: McpClient): Promise<Extension> {
  const tools = await client.listTools();
  return defineExtension({
    name: mcpExtensionName(server),
    tools: tools.map((tool) =>
      defineTool({
        name: createMcpToolName(server, tool.name),
        description: tool.description ?? tool.title ?? tool.name,
        // Plain JSON Schema from the server; the model fills it, and the server checks the arguments.
        parameters: normalizeMcpInputSchema(tool.inputSchema) as Schema<Record<string, unknown>>,
        execute: async (args, _api, context) => {
          const result = await client.callTool(tool.name, args, { signal: context.abortSignal });
          const { content } = await limitMcpContent(await toMcpModelContent(server, result));
          return { output: content, isError: result.isError === true };
        },
      }),
    ),
  });
}
