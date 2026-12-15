import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { sandboxDiff } from "./format.ts";
import type { Answer } from "./server.ts";

const room = z.number().int().positive().describe("The room's number: 3 for #3.");

export function sandboxTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "sandbox_diff",
    {
      description:
        "Read the last VM report of changes against the room's base, or one file's full patch. Does not refresh the report or start the VM.",
      inputSchema: z.object({ room, path: z.string().optional() }),
    },
    ({ room: id, path }) =>
      answer(async ({ rooms }) => {
        const result = await rooms.diff(id, path);
        switch (result.kind) {
          case "no-report":
            return `#${id} · No report yet.`;
          case "missing":
            return `Path ${JSON.stringify(path)} is not in #${id}'s changes.`;
          case "unavailable":
            throw new Error(
              `The patch for ${JSON.stringify(path)} is unavailable in the last report; it will appear after the VM reports again.`,
            );
          case "patch":
            return result.patch;
          case "summary":
            return sandboxDiff(id, result.base, result.at, result.diff);
        }
      }),
  );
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
