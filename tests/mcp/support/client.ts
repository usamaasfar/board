import type { CallToolResult } from "@modelcontextprotocol/server";
import type { mcpHandler } from "../../../src/mcp/server.ts";

/** Bound each request phase so a stalled handler or SSE response cannot hang a suite. */
export async function bounded<T>(promise: Promise<T>, description: string, state: () => string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}. Last state: ${state()}`)), 5000);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Stateless JSON-RPC over the same Request interface as an MCP caller. */
export function client(handler: ReturnType<typeof mcpHandler>) {
  async function rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const response = await bounded(
      handler.fetch(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      ),
      `MCP ${method} request`,
      () => "fetching",
    );
    const raw = await bounded(response.text(), `MCP ${method} response`, () => "consuming SSE");
    if (!response.ok) throw new Error(`MCP ${method}: HTTP ${response.status}: ${raw}`);
    const line = raw.split("\n").find((item) => item.startsWith("data:"));
    if (!line) throw new Error(`MCP ${method}: no data: ${raw}`);
    const payload = JSON.parse(line.slice(5)) as { error?: { message: string }; result?: T };
    if (payload.error) throw new Error(`MCP ${method}: ${payload.error.message}`);
    if (payload.result === undefined || payload.result === null)
      throw new Error(`MCP ${method}: missing result: ${raw}`);
    return payload.result;
  }

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await rpc<CallToolResult>("tools/call", { name, arguments: args });
    if (!Array.isArray(result.content)) throw new Error(`MCP ${name}: missing content`);
    return {
      content: result.content,
      text: result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
      isError: result.isError === true,
    };
  }
  return { rpc, call };
}
