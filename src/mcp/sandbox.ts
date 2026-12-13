import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { RoomId } from "./rooms/read.ts";
import type { Answer } from "./server.ts";

const Branch = z.string().min(1).describe("A branch of your repository: main, review/login");

/** Moving work between the repository and a room's sandbox: explicit, durable, reported in the room. */
export function sandboxTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "sandbox_pull",
    {
      description:
        "Merge a branch of your repository into the room's sandbox, its pending work committed first. Conflicts are an error and stay in the sandbox for the manager to resolve. If still under way, read the result in the room's history.",
      inputSchema: z.object({ room: RoomId, branch: Branch }),
    },
    ({ room, branch }) =>
      answer(
        async ({ rooms }) =>
          (await rooms.transfer(room, "pull", branch)) ??
          `Pulling ${branch} into #${room}: still under way. room_read shows the result.`,
      ),
  );
  server.registerTool(
    "sandbox_push",
    {
      description:
        "Put the room's work on a branch of your repository, its pending work committed first: creates the branch or fast-forwards it. Never changes your checkout. If the target has commits the room doesn't, pull it first or push to a new branch. If still under way, read the result in the room's history.",
      inputSchema: z.object({ room: RoomId, branch: Branch }),
    },
    ({ room, branch }) =>
      answer(
        async ({ rooms }) =>
          (await rooms.transfer(room, "push", branch)) ??
          `Pushing #${room} to ${branch}: still under way. room_read shows the result.`,
      ),
  );
}
