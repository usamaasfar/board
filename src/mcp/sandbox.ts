import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Answer } from "./server.ts";

const room = z.number().int().positive().describe("The room's number: 3 for #3.");

export function sandboxTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "sandbox_pull",
    {
      description:
        "Merge a repository branch into a room's sandbox. The room's manager is told how it went, in the room.",
      inputSchema: z.object({ room, branch: z.string().min(1) }),
    },
    ({ room: id, branch }) =>
      answer(async ({ rooms }) => {
        await rooms.pull(id, branch);
        return `Pulling ${branch} into #${id}. Its manager will say how it went.`;
      }),
  );
  server.registerTool(
    "sandbox_push",
    {
      description:
        "Put a room's work on a repository branch, its own board/<board>/room-<n> by default. Git refuses anything but a fast-forward. The room's manager is told how it went.",
      inputSchema: z.object({ room, branch: z.string().min(1).optional() }),
    },
    ({ room: id, branch }) =>
      answer(async ({ rooms }) => {
        await rooms.push(id, branch);
        return `Pushing #${id}'s work${branch ? ` to ${branch}` : ""}. Its manager will say how it went.`;
      }),
  );
}
