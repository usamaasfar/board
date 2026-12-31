import { type CallToolResult, createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type * as z from "zod";
import type { Board } from "../board/board.ts";
import { pageTools } from "./pages.ts";
import { roomTools } from "./rooms.ts";
import { sandboxTools } from "./sandbox.ts";
import { taskTools } from "./tasks.ts";
import { viewTool } from "./view.ts";

const INSTRUCTIONS = `Board is this repository's persistent workspace for coding agents. Hand work to a room: room_create opens one
with its own manager, who runs a team of workers in the room's sandbox, a clone of the repo on branch board/<board>/room-<n>.
Talk to the manager with room_send; read its answers with room_read. Rooms keep their history, so a new session can pick
up any room where the last one left it: start with view. Tasks track commitments across rooms and pages hold shared
knowledge; only you write them. room_create can fetch a configured remote branch, but never edits your checkout or local branches.
Move work between an existing room and the repository with sandbox_export and sandbox_import. Attach files to a message with room_send; read files or a directory tree out of a room with sandbox_download (small direct results only; use scripts/sandbox-copy.ts for real transfers; Node.js is checked only when sandbox_download runs). Cleanup removes a closed room's sandbox once its last close is more than 7 days old; it cannot reopen after removal.`;

type McpBoard = Pick<Board, "pages" | "tasks" | "rooms" | "overview">;

type ToolResult = string | CallToolResult;

/** Register a tool whose implementation runs against the current Board. */
function tools(
  server: McpServer,
  board: () => McpBoard | undefined,
  shutdown: AbortSignal | undefined,
  request: AbortSignal | undefined,
) {
  return function register<Input>(
    name: string,
    config: { description: string; inputSchema: z.ZodType<Input> },
    run: (board: McpBoard, input: Input, signal: AbortSignal) => ToolResult | Promise<ToolResult>,
  ) {
    server.registerTool(name, config, async (input, context) => {
      const open = board();
      if (!open) return reply("The Board is starting or stopping. Try again in a moment.", true);
      const signals = [context.mcpReq.signal];
      if (shutdown) signals.push(shutdown);
      if (request) signals.push(request);
      const signal = signals.length === 1 ? context.mcpReq.signal : AbortSignal.any(signals);
      try {
        const result = await run(open, input, signal);
        return typeof result === "string" ? reply(result) : result;
      } catch (error) {
        return reply(error instanceof Error ? error.message : String(error), true);
      }
    });
  };
}

export type Register = ReturnType<typeof tools>;

const reply = (text: string, isError = false): CallToolResult => ({ content: [{ type: "text", text }], isError });

/** The MCP endpoint coding agents use: stateless, one server per request, every tool on this Board. */
export function mcpHandler(board: () => McpBoard | undefined, shutdown?: AbortSignal) {
  return createMcpHandler((context) => {
    const server = new McpServer({ name: "board", version: "1" }, { instructions: INSTRUCTIONS });
    const register = tools(server, board, shutdown, context.requestInfo?.signal);
    viewTool(register);
    roomTools(register);
    sandboxTools(register);
    taskTools(register);
    pageTools(register);
    return server;
  });
}
