import type { CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Board } from "../board/board.ts";
import type { Diff } from "../shared/sandbox.ts";
import type { Register } from "./server.ts";

/** The room's changes now against its pinned base. */
function diffSummary(room: number, base: string, diff: Diff): string {
  const header = `#${room} · base ${base.slice(0, 7)}`;
  if (!diff.files.length) return `${header}\nNo changes.`;
  const paths = diff.files.map((file) =>
    file.path.trim() !== file.path || file.path.includes('"') || [...file.path].some((char) => char.charCodeAt(0) < 32)
      ? JSON.stringify(file.path)
      : file.path,
  );
  const width = paths.reduce((max, path) => Math.max(max, path.length), 0);
  const lines = diff.files.map(
    (file, i) => `  ${file.status} ${(paths[i] ?? "").padEnd(width)}    +${file.added} −${file.removed}`,
  );
  return `${header}\nChanges  +${diff.added} −${diff.removed}\n${lines.join("\n")}`;
}

const room = z.number().int().positive().describe("The room's number: 3 for #3.");

type Rooms = Board["rooms"];

export async function sandboxDiff(
  { rooms }: { rooms: Pick<Rooms, "diff"> },
  { room: id, path }: { room: number; path?: string },
) {
  const result = await rooms.diff(id, path);
  if (path === undefined) return diffSummary(id, result.base, result.diff);
  if (!result.diff.files.some((file) => file.path === path))
    return `Path ${JSON.stringify(path)} is not in #${id}'s changes.`;
  if (!result.file) throw new Error(`The patch for ${JSON.stringify(path)} is unavailable.`);
  return result.file.patch;
}

export async function sandboxRead(
  { rooms }: { rooms: Pick<Rooms, "readFile"> },
  { room: id, path }: { room: number; path: string },
): Promise<string | CallToolResult> {
  const read = await rooms.readFile(id, path);
  if (read.kind === "image") return { content: [{ type: "image", data: read.data, mimeType: read.mimeType }] };
  return read.text;
}

export async function sandboxImport(
  { rooms }: { rooms: Pick<Rooms, "pull"> },
  { room: id, branch }: { room: number; branch: string },
) {
  await rooms.pull(id, branch);
  return `Importing ${branch} into #${id}. Its manager will say how it went.`;
}

async function sandboxDownload(
  { rooms }: { rooms: Pick<Rooms, "downloadCopy"> },
  { room: id, path }: { room: number; path: string },
  signal?: AbortSignal,
) {
  return JSON.stringify(await rooms.downloadCopy(id, path, signal));
}

export async function sandboxExport(
  { rooms }: { rooms: Pick<Rooms, "push"> },
  { room: id, branch }: { room: number; branch?: string },
) {
  await rooms.push(id, branch);
  return `Exporting #${id}'s work${branch ? ` to ${branch}` : ""}. Its manager will say how it went.`;
}

export function sandboxTools(register: Register) {
  register(
    "sandbox_diff",
    {
      description:
        "Read the room's changes now against its base, or one file's full patch. Asks the VM directly and starts it if idle.",
      inputSchema: z.object({ room, path: z.string().optional() }),
    },
    sandboxDiff,
  );
  register(
    "sandbox_read",
    {
      description:
        "Read one file from the room's sandbox as text or an image, starting its VM if idle. Absolute paths only, under /work/ or the room's file area /var/lib/board/. Text up to 1 MiB; images (png, jpg, jpeg, gif, webp) up to 2 MiB.",
      inputSchema: z.object({
        room,
        path: z.string().min(1).describe("An absolute sandbox path under /work/ or /var/lib/board/."),
      }),
    },
    sandboxRead,
  );
  register(
    "sandbox_download",
    {
      description:
        "Download one regular file or one directory tree from a room's sandbox as JSON: a file returns {kind:'file',path,size,sha256,data}, and a directory walks recursively into {kind:'tree',path,files:[{path,size,sha256,data}]}. Read-only; closed retained sandboxes may wake without reopening. Refuses symlinks or special files anywhere in a tree, naming the path; skips .git and never returns empty directories. One bounded transfer per call: at most 512 returned files, 8 MiB total raw, 4096 visited non-.git entries, relative paths at most 1024 bytes and 256 KiB total, depth 32. Node.js is checked only when this tool runs, inside the VM before any read or mutation (the shipped node:24 image has it); other tools and an image without Node work normally until this tool is called. Direct output is small-only because model-facing clients truncate large results; use scripts/sandbox-copy.ts for real file and tree transfers.",
      inputSchema: z.object({
        room,
        path: z.string().min(1).describe("An absolute sandbox path under /work or /var/lib/board."),
      }),
    },
    sandboxDownload,
  );
  register(
    "sandbox_import",
    {
      description:
        "Import a local repository branch into a room by merging it in the sandbox. The room's manager is told how it went.",
      inputSchema: z.object({ room, branch: z.string().min(1) }),
    },
    sandboxImport,
  );
  register(
    "sandbox_export",
    {
      description:
        "Export a room's work to a local repository branch, its own board/<board>/room-<n> by default. Git refuses anything but a fast-forward. The room's manager is told how it went.",
      inputSchema: z.object({ room, branch: z.string().min(1).optional() }),
    },
    sandboxExport,
  );
}
