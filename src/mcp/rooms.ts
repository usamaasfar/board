import * as z from "zod";
import type { Board } from "../board/board.ts";
import type { Said } from "../board/rooms/history.ts";
import type { RoomWait } from "../board/rooms/rooms.ts";
import { BASE64, hasControl, MAX_SEND_BYTES, MAX_SEND_FILES } from "../board/sandbox/files.ts";
import type { Register } from "./server.ts";

type Room = Awaited<ReturnType<Board["rooms"]["list"]>>[number];

/** `#3  Cold start  (open, idle)  sandbox idle`, or the sandbox's failure with its error. */
const roomLine = ({ id, title, state, activity, sandbox, sandboxError }: Room) => {
  const status = state === "open" ? `open, ${activity}` : state;
  const failure = sandboxError?.replace(/\s+/g, " ").trim();
  const note = sandbox === "failed" ? `  sandbox failed${failure ? `: ${failure}` : ""}` : `  sandbox ${sandbox}`;
  return `#${id}  ${title}  (${status})${note}`;
};

export const roomLines = (rooms: Room[]) =>
  rooms
    .map((room) => roomLine(room) + room.workers.map((worker) => `\n    ${worker.id}  ${worker.activity}`).join(""))
    .join("\n") || "No rooms.";

const room = z.number().int().positive().describe("The room's number: 3 for #3.");

/** Validates and decodes a `room_send` files list: bare names, strict base64, and the send's size and count caps. */
function decodeFiles(files: readonly { filename: string; data: string }[]) {
  if (files.length > MAX_SEND_FILES) throw new Error(`At most ${MAX_SEND_FILES} files can be sent at once.`);
  let total = 0;
  return files.map(({ filename, data }) => {
    if (!filename) throw new Error("A file needs a name.");
    if (Buffer.byteLength(filename, "utf8") > 128)
      throw new Error(`File name ${JSON.stringify(filename)} is longer than 128 bytes.`);
    if (filename.includes("/") || filename.includes("\\") || hasControl(filename))
      throw new Error(
        `File name ${JSON.stringify(filename)} must be a bare name without /, \\, NUL or control characters.`,
      );
    if (filename.startsWith(".")) throw new Error(`File name ${JSON.stringify(filename)} must not start with a dot.`);
    if (!BASE64.test(data)) throw new Error(`File ${JSON.stringify(filename)} data is not strict base64.`);
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    if (bytes.length > MAX_SEND_BYTES)
      throw new Error(
        `File ${JSON.stringify(filename)} is ${bytes.length} bytes; files are limited to ${MAX_SEND_BYTES} bytes.`,
      );
    total += bytes.length;
    if (total > MAX_SEND_BYTES)
      throw new Error(`The files total ${total} bytes; one send is limited to ${MAX_SEND_BYTES} bytes.`);
    return { filename, data: bytes };
  });
}

const transcript = ({ from, text }: Said) => `${from === "manager" ? "manager" : "input"}: ${text}`;

type RoomQueue = Awaited<ReturnType<Board["rooms"]["queue"]>>;

const WAIT = {
  startup: "waiting for sandbox startup",
  delivery: "sandbox running; waiting to be delivered",
  retry: "waiting for sandbox retry",
  sandbox: "waiting for sandbox",
} as const;

/** A current `Queue:` block: entries in stored order with their mode, pending ones with what they wait for. */
function queueBlock({ queued, wait }: RoomQueue): string {
  if (!queued.length) return "";
  const entries = queued.map((item) => {
    const note = item.waiting ? ` (${WAIT[wait]})` : "";
    return `  [${item.mode}] ${item.from}: ${item.text}${note}`;
  });
  const mixed = queued.some((item) => item.mode === "steer") && queued.some((item) => item.mode === "followUp");
  return [
    "Queue:",
    ...entries,
    ...(mixed ? ["Note: queued in listed order; mixed steer/follow-up delivery order can differ."] : []),
  ].join("\n");
}

/** A room's title when none is given: the message's first non-empty line, at most 80 characters. */
function defaultTitle(message: string): string {
  const line = message.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  return line.trim().slice(0, 80) || "Untitled";
}

export async function roomCreate(
  { rooms }: { rooms: Pick<Board["rooms"], "create"> },
  { message, title, branch }: { message: string; title?: string; branch?: string },
  signal?: AbortSignal,
) {
  const named = title ?? defaultTitle(message);
  return `Opened room #${(await rooms.create({ title: named, brief: message, branch }, signal)).id}.`;
}

export async function roomRead(
  { rooms }: { rooms: Pick<Board["rooms"], "read" | "history" | "queue"> },
  { room: id, worker, limit, page }: { room: number; worker?: string; limit?: number; page?: string },
) {
  if (worker !== undefined || limit !== undefined || page !== undefined) {
    const { messages, next } = await rooms.history(id, { worker, limit, page });
    const messagesText = messages.map(transcript).join("\n\n") || "Nothing yet.";
    const exchange = `${messagesText}${next ? `\n\nEarlier: page ${next}` : ""}`;
    if (page !== undefined) return exchange;
    const queue = queueBlock(await rooms.queue(id, { worker }));
    return queue ? `${queue}\n\n${exchange}` : exchange;
  }
  const { base, comparison, latestAnswer, ...room } = await rooms.read(id);
  const startingPoint = base
    ? `${base.commit.slice(0, 7)} (${base.branch})`
    : "unknown (created before bases were recorded)";
  const queue = queueBlock(await rooms.queue(id));
  const pins = comparison
    ? `start ${startingPoint}\ncompare ${comparison.commit.slice(0, 7)} (${comparison.branch}, pinned at creation)`
    : `base ${startingPoint}`;
  const baseLine = `${roomLine(room)}\n${pins}`;
  return `${baseLine}${queue ? `\n${queue}` : ""}\n\n${latestAnswer ?? "No answer yet."}`;
}

function formatWait(room: RoomWait): string {
  const head = `#${room.id}  ${room.title}`;
  if (room.status === "pending") {
    const why =
      room.pending === "startup"
        ? "waiting for sandbox startup"
        : room.pending === "report"
          ? "waiting for worker report"
          : "working";
    return `${head}  pending: ${why}`;
  }
  switch (room.outcome) {
    case "answer":
      return `${head}  settled: answer\n${room.answer}`;
    case "closed": {
      const state = room.state === "expired" ? "expired" : "closed";
      return room.answer === undefined
        ? `${head}  settled: ${state}, no answer`
        : `${head}  settled: ${state}\n${room.answer}`;
    }
    case "stopped":
      return `${head}  settled: stopped, no answer${room.detail === undefined ? "" : `: ${room.detail}`}`;
    case "failed":
      return `${head}  settled: failed: ${room.reason}${room.detail === undefined ? "" : `: ${room.detail}`}`;
    case "sandbox-failed":
      return `${head}  settled: sandbox failed: ${room.error}`;
    case "no-answer":
      return `${head}  settled: no answer yet`;
  }
}

export async function roomWait(
  { rooms }: { rooms: Pick<Board["rooms"], "wait"> },
  { rooms: ids, timeout }: { rooms: number[]; timeout: number },
  signal: AbortSignal,
) {
  const results = await rooms.wait(ids, timeout * 1000, signal);
  return results.map(formatWait).join("\n\n");
}

export async function roomSend(
  { rooms }: { rooms: Pick<Board["rooms"], "send"> },
  {
    room: id,
    message,
    followUp,
    files,
  }: { room: number; message: string; followUp?: boolean; files?: { filename: string; data: string }[] },
) {
  if (!files?.length) {
    await rooms.send(id, message, { followUp });
    return `Sent to #${id}.`;
  }
  const placed = await rooms.send(id, message, { followUp, files: decodeFiles(files) });
  return `Sent to #${id}. Files: ${placed.join(", ")}`;
}

export async function roomRename(
  { rooms }: { rooms: Pick<Board["rooms"], "rename"> },
  { room: id, title }: { room: number; title: string },
) {
  await rooms.rename(id, title);
  return `Renamed #${id}.`;
}

export async function roomStop({ rooms }: { rooms: Pick<Board["rooms"], "stop"> }, { room: id }: { room: number }) {
  await rooms.stop(id);
  return `Stopped #${id}.`;
}

export async function roomClose({ rooms }: { rooms: Pick<Board["rooms"], "close"> }, { room: id }: { room: number }) {
  await rooms.close(id);
  return `Closed #${id}.`;
}

export async function roomReopen({ rooms }: { rooms: Pick<Board["rooms"], "reopen"> }, { room: id }: { room: number }) {
  await rooms.reopen(id);
  return `Reopened #${id}.`;
}

export function roomTools(register: Register) {
  register(
    "room_create",
    {
      description:
        "Open a room and brief its manager. Omit branch to start at the local default tip plus working files if checked out. A local branch starts at its committed tip only. A configured remote branch (e.g. origin/feature) is fetched and pinned before opening; failure opens no room. The sandbox starts before the manager. The title defaults to the message's first non-empty line (at most 80 characters, or Untitled).",
      inputSchema: z.object({
        message: z.string().min(1),
        title: z.string().min(1).max(80).optional(),
        branch: z.string().min(1).optional(),
      }),
    },
    roomCreate,
  );
  register(
    "room_read",
    {
      description:
        "A room now, its sandbox, its starting commit and pinned comparison, its manager's latest final answer, and its current queue. A failed sandbox shows its error. With worker, page or limit, an exchange instead, newest first; each page names the next. worker reads one of its workers, like 2-coder. Current reads show queued messages and their steer or follow-up mode, for the manager or the named worker; paged history does not.",
      inputSchema: z.object({
        room,
        worker: z.string().optional(),
        limit: z.number().int().positive().optional(),
        page: z.string().optional().describe("The page a previous room_read named."),
      }),
    },
    roomRead,
  );
  register(
    "room_wait",
    {
      description:
        "Wait read-only for all listed rooms to settle, or timeout seconds pass (at most 900). Returns each settled manager final answer verbatim, or stopped/failed/closed/no-answer status, and names rooms still pending and why at timeout. Never starts a VM or changes rooms. Set the client request timeout above timeout (for 900 s, configure 910–930 s on the MCP server).",
      inputSchema: z.object({
        rooms: z.array(room).min(1),
        timeout: z.number().positive().max(900).describe("Seconds to wait, at most 900."),
      }),
    },
    roomWait,
  );
  /*
   * The MCP HTTP handler caps the whole JSON body at 4 MiB, and base64 inflates bytes by about 4/3; the message,
   * filenames and JSON envelope need headroom. Hence the deliberately conservative 2 MiB decoded cap below, under that
   * transport limit, which the tool does not change. Measured figures are in docs/mcp.md: 3,000,000 decoded bytes
   * passed; exactly 3 MiB decoded got HTTP 413 before room_send ran.
   */
  register(
    "room_send",
    {
      description:
        "Message a room's manager. It steers a run in progress, or starts one, and reopens a closed room. A message that starts work waits for the sandbox to come up first. With followUp, it waits for the current answer first. With files, waits for the upload to /var/lib/board in the room's sandbox before admitting the message, and lists the sandbox paths.",
      inputSchema: z.object({
        room,
        message: z.string().min(1),
        followUp: z.boolean().optional(),
        files: z
          .array(
            z.object({
              filename: z
                .string()
                .describe("A bare file name of at most 128 bytes, without /, \\, control characters or a leading dot."),
              data: z.string().describe("The file's bytes as strict base64."),
            }),
          )
          .optional()
          .describe(
            "Files for the room's sandbox /var/lib/board area: at most 8, 2 MiB decoded in all. The call waits for the upload, not a reply.",
          ),
      }),
    },
    roomSend,
  );
  register(
    "room_rename",
    {
      description: "Change a room's title. Its identity, history and branch stay.",
      inputSchema: z.object({ room, title: z.string().min(1).max(80) }),
    },
    roomRename,
  );
  register(
    "room_stop",
    {
      description: "Stop a room's work: its manager's run and all its workers. The room stays open.",
      inputSchema: z.object({ room }),
    },
    roomStop,
  );
  register(
    "room_close",
    {
      description:
        "Close a room: stop its work and its VM. It stays readable. Sending to it, or room_reopen, brings it back.",
      inputSchema: z.object({ room }),
    },
    roomClose,
  );
  register(
    "room_reopen",
    { description: "Reopen a closed room without sending anything.", inputSchema: z.object({ room }) },
    roomReopen,
  );
}
