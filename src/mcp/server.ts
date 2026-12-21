import { type CallToolResult, createMcpHandler, McpServer } from "@modelcontextprotocol/server";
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
knowledge; only you write them. Move Git work explicitly with sandbox_export and sandbox_import: nothing else writes to your
repository. Cleanup removes a closed room's sandbox once its last close is more than 7 days old; it cannot reopen after removal.`;

/** Runs a tool's work on the open Board and returns its text or its own result, or its refusal as the tool's error. */
export type Answer = (
  run: (board: Board) => Promise<string | CallToolResult> | string | CallToolResult,
) => Promise<CallToolResult>;

const reply = (text: string, isError = false): CallToolResult => ({ content: [{ type: "text", text }], isError });

/** The MCP endpoint coding agents use: stateless, one server per request, every tool on this Board. */
export function mcpHandler(board: () => Board | undefined) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: "board", version: "1" }, { instructions: INSTRUCTIONS });
    const answer: Answer = async (run) => {
      const open = board();
      if (!open) return reply("The Board is starting or stopping. Try again in a moment.", true);
      try {
        const result = await run(open);
        return typeof result === "string" ? reply(result) : result;
      } catch (error) {
        return reply(error instanceof Error ? error.message : String(error), true);
      }
    };
    viewTool(server, answer);
    roomTools(server, answer);
    sandboxTools(server, answer);
    taskTools(server, answer);
    pageTools(server, answer);
    return server;
  });
}
