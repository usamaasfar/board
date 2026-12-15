import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Said } from "../board/rooms/history.ts";
import type { Answer } from "./server.ts";

const room = z.number().int().positive().describe("The room's number: 3 for #3.");

const transcript = ({ from, text }: Said) => `${from === "manager" ? "manager" : "input"}: ${text}`;

export function roomTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "room_create",
    {
      description:
        "Open a room with its own manager and give it the outcome you want. The manager answers in the room; read it with room_read. The title defaults to the message's first line.",
      inputSchema: z.object({ message: z.string().min(1), title: z.string().min(1).max(80).optional() }),
    },
    ({ message, title }) =>
      answer(async ({ rooms }) => {
        const named = title ?? (message.split("\n")[0] ?? message).slice(0, 80);
        return `Opened room #${(await rooms.create({ title: named, brief: message })).id}.`;
      }),
  );
  server.registerTool(
    "room_read",
    {
      description:
        "A room now, and its manager's latest final answer. With worker, page or limit, an exchange instead, newest first; each page names the next. worker reads one of its workers, like 2-coder.",
      inputSchema: z.object({
        room,
        worker: z.string().optional(),
        limit: z.number().int().positive().optional(),
        page: z.string().optional().describe("The page a previous room_read named."),
      }),
    },
    ({ room: id, worker, limit, page }) =>
      answer(async ({ rooms }) => {
        if (worker !== undefined || limit !== undefined || page !== undefined) {
          const { messages, next } = await rooms.history(id, { worker, limit, page });
          return `${messages.map(transcript).join("\n\n") || "Nothing yet."}${next ? `\n\nEarlier: page ${next}` : ""}`;
        }
        const { title, state, activity, latestAnswer } = await rooms.read(id);
        return `#${id}  ${title}  (${state === "open" ? `open, ${activity}` : state})\n\n${latestAnswer ?? "No answer yet."}`;
      }),
  );
  server.registerTool(
    "room_send",
    {
      description:
        "Message a room's manager. It steers a run in progress, or starts one, and reopens a closed room. With followUp, it waits for the current answer first.",
      inputSchema: z.object({ room, message: z.string().min(1), followUp: z.boolean().optional() }),
    },
    ({ room: id, message, followUp }) =>
      answer(async ({ rooms }) => {
        await rooms.send(id, message, { followUp });
        return `Sent to #${id}.`;
      }),
  );
  server.registerTool(
    "room_rename",
    {
      description: "Change a room's title. Its identity, history and branch stay.",
      inputSchema: z.object({ room, title: z.string().min(1).max(80) }),
    },
    ({ room: id, title }) =>
      answer(async ({ rooms }) => {
        await rooms.rename(id, title);
        return `Renamed #${id}.`;
      }),
  );
  server.registerTool(
    "room_stop",
    {
      description: "Stop a room's work: its manager's run and all its workers. The room stays open.",
      inputSchema: z.object({ room }),
    },
    ({ room: id }) =>
      answer(async ({ rooms }) => {
        await rooms.stop(id);
        return `Stopped #${id}.`;
      }),
  );
  server.registerTool(
    "room_continue",
    {
      description: "Continue a stopped room's manager from where it was, without a new message.",
      inputSchema: z.object({ room }),
    },
    ({ room: id }) =>
      answer(async ({ rooms }) => {
        await rooms.resume(id);
        return `Continued #${id}.`;
      }),
  );
  server.registerTool(
    "room_close",
    {
      description:
        "Close a room: stop its work and its VM. It stays readable. Sending to it, or room_reopen, brings it back.",
      inputSchema: z.object({ room }),
    },
    ({ room: id }) =>
      answer(async ({ rooms }) => {
        await rooms.close(id);
        return `Closed #${id}.`;
      }),
  );
  server.registerTool(
    "room_reopen",
    { description: "Reopen a closed room without sending anything.", inputSchema: z.object({ room }) },
    ({ room: id }) =>
      answer(async ({ rooms }) => {
        await rooms.reopen(id);
        return `Reopened #${id}.`;
      }),
  );
}
