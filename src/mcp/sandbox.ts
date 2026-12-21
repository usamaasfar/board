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
        "Read the room's changes now against its base, or one file's full patch. Asks the VM directly and starts it if idle.",
      inputSchema: z.object({ room, path: z.string().optional() }),
    },
    ({ room: id, path }) =>
      answer(async ({ rooms }) => {
        const result = await rooms.diff(id, path);
        if (path !== undefined) {
          if (!result.diff.files.some((file) => file.path === path))
            return `Path ${JSON.stringify(path)} is not in #${id}'s changes.`;
          if (!result.file) throw new Error(`The patch for ${JSON.stringify(path)} is unavailable.`);
          return result.file.patch;
        }
        return sandboxDiff(id, result.base, result.diff);
      }),
  );
  server.registerTool(
    "sandbox_read",
    {
      description:
        "Read one file from the room's sandbox as text or an image, starting its VM if idle. Absolute paths only, under /work/ or the room's file area /var/lib/board/. Text up to 1 MiB; images (png, jpg, jpeg, gif, webp) up to 2 MiB.",
      inputSchema: z.object({
        room,
        path: z.string().min(1).describe("An absolute sandbox path under /work/ or /var/lib/board/."),
      }),
    },
    ({ room: id, path }) =>
      answer(async ({ rooms }) => {
        const read = await rooms.readFile(id, path);
        if (read.kind === "image") return { content: [{ type: "image", data: read.data, mimeType: read.mimeType }] };
        return read.text;
      }),
  );
  server.registerTool(
    "sandbox_import",
    {
      description:
        "Import a local repository branch into a room by merging it in the sandbox. The room's manager is told how it went.",
      inputSchema: z.object({ room, branch: z.string().min(1) }),
    },
    ({ room: id, branch }) =>
      answer(async ({ rooms }) => {
        await rooms.pull(id, branch);
        return `Importing ${branch} into #${id}. Its manager will say how it went.`;
      }),
  );
  server.registerTool(
    "sandbox_export",
    {
      description:
        "Export a room's work to a local repository branch, its own board/<board>/room-<n> by default. Git refuses anything but a fast-forward. The room's manager is told how it went.",
      inputSchema: z.object({ room, branch: z.string().min(1).optional() }),
    },
    ({ room: id, branch }) =>
      answer(async ({ rooms }) => {
        await rooms.push(id, branch);
        return `Exporting #${id}'s work${branch ? ` to ${branch}` : ""}. Its manager will say how it went.`;
      }),
  );
}
