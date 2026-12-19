import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { roomLines, taskLines } from "./format.ts";
import type { Answer } from "./server.ts";

export function viewTool(server: McpServer, answer: Answer) {
  server.registerTool(
    "view",
    {
      description:
        "What is on the Board now: its rooms with their sandbox state and workers, its tasks, and its pages. Start here.",
      inputSchema: z.object({}),
    },
    () =>
      answer(async (board) => {
        const { rooms, tasks, pages } = await board.overview();
        const paths = pages.map(({ path, title }) => `${path}  ${title}`).join("\n") || "No pages.";
        return `Rooms\n${roomLines(rooms)}\n\nTasks\n${taskLines(tasks)}\n\nPages\n${paths}`;
      }),
  );
}
