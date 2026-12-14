import { type CallToolResult, createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Board } from "../board/board.ts";
import { BoardError } from "../board/state.ts";
import { pageTools } from "./pages.ts";
import { roomLifecycleTools } from "./rooms/lifecycle.ts";
import { roomReadTools } from "./rooms/read.ts";
import { sandboxTools } from "./sandbox.ts";
import { taskTools } from "./tasks.ts";
import { viewTool } from "./view.ts";

const INSTRUCTIONS = `Board is this repository's persistent workspace for coding agents. Hand work to a room: room_create opens one
with its own manager, who runs a team of workers in the room's sandbox (a clone of the repo on branch board/<board>/room-<n>)
and answers you in the room. Talk to it with room_send; read its answers with room_read. Rooms keep their history, so a
new session picks up any room where the last one left it: start with view. Tasks track commitments across rooms; pages
hold shared knowledge. Move Git work explicitly with sandbox_push and sandbox_pull: nothing else writes to your repo, and a
closed room's sandbox is removed after 32 days.`;

export type Content = CallToolResult["content"][number];

/** Runs a tool's work on the open Board: its text, or text and images, or its refusal as the tool's error. */
export type Answer = (run: (board: Board) => Promise<string | Content[]>) => Promise<CallToolResult>;

/**
 * The MCP endpoint coding agents use: `/mcp`, stateless, one server per request, every tool on this Board. A tool
 * called before the Board is open, or while it closes, says so; a refusal comes back as the tool's error.
 */
export function mcpHandler(board: () => Board | undefined) {
  return createMcpHandler(() => {
    const server = new McpServer({ name: "board", version: "1" }, { instructions: INSTRUCTIONS });
    const answer: Answer = async (run) => {
      const open = board();
      if (!open) return failure("The Board is starting or stopping. Try again in a moment.");
      try {
        const reply = await run(open);
        return { content: typeof reply === "string" ? [{ type: "text", text: reply }] : reply };
      } catch (error) {
        if (!(error instanceof BoardError)) console.error(error);
        return failure(error instanceof Error ? error.message : String(error));
      }
    };
    viewTool(server, answer);
    roomLifecycleTools(server, answer);
    roomReadTools(server, answer);
    taskTools(server, answer);
    pageTools(server, answer);
    sandboxTools(server, answer);
    return server;
  });
}

const failure = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
