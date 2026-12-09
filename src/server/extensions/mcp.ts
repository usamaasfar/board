import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import {
  createMcpToolName,
  limitMcpContent,
  type McpClient,
  mcpNamespace,
  normalizeMcpInputSchema,
  toMcpModelContent,
} from "@earendil-works/pi-mcp";
import type { Schema } from "@earendil-works/pi-schema";
import type { McpServer } from "../../config.ts";

/** The extension of an MCP server, named like its tools' prefix: `mcp__context7`. */
export const mcpExtensionName = (server: string) => mcpNamespace(server);

export const isMcpExtension = (extension: Extension) => extension.name.startsWith("mcp__");

/** An MCP server's tools, named `mcp__<server>__<tool>` and called over `client`. */
export async function mcpExtension(server: McpServer, client: McpClient): Promise<Extension> {
  const tools = await client.listTools();
  return defineExtension({
    name: mcpExtensionName(server.name),
    tools: tools.map((tool) =>
      defineTool({
        name: createMcpToolName(server.name, tool.name),
        description: tool.description ?? tool.title ?? tool.name,
        // Plain JSON Schema from the server; the model fills it, and the server checks the arguments.
        parameters: normalizeMcpInputSchema(tool.inputSchema) as Schema<Record<string, unknown>>,
        execute: async (args, _api, context) => {
          const result = await client.callTool(tool.name, args, { signal: context.abortSignal });
          const { content } = await limitMcpContent(await toMcpModelContent(server.name, result));
          return { output: content, isError: result.isError === true };
        },
      }),
    ),
  });
}
