import type { ImageContent } from "@earendil-works/pi-ai";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Answer } from "../server.ts";
import { RoomId } from "./read.ts";

const Title = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\r\n]+$/, "Use a single-line title");
const Images = z
  .array(z.object({ data: z.string().describe("Base64"), mimeType: z.string().describe("image/png") }))
  .optional()
  .describe("Screenshots, mockups, diagrams");

/** Delegating to rooms and steering them: open, message, rename, stop, continue, close and reopen. */
export function roomLifecycleTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "room_create",
    {
      description:
        "Open a room with a manager whose first message is yours: the outcome you want, why, what you know, and how you'll judge the result.",
      inputSchema: z.object({
        message: z.string().min(1),
        title: Title.optional().describe("Defaults to the message's first line"),
        images: Images,
      }),
    },
    ({ message, title, images }) =>
      answer(async ({ rooms }) => {
        const { id, notes } = await rooms.create(message, toImages(images), title);
        return lines(`Opened #${id}. Its manager has your message; read its answer with room_read(${id}).`, notes);
      }),
  );
  server.registerTool(
    "room_rename",
    {
      description: "Change a room's title; its number, history and branch stay.",
      inputSchema: z.object({ room: RoomId, title: Title }),
    },
    ({ room, title }) =>
      answer(async ({ rooms }) => {
        await rooms.rename(room, title);
        return `Renamed #${room} to ${title}.`;
      }),
  );
  server.registerTool(
    "room_send",
    {
      description:
        "Send the room's manager a message: an answer, a change of plan, the next step. It steers the manager's current run, or starts one; followUp waits for the current run's answer instead. A closed room opens again with it, until 32 days after it closed. Doesn't wait for the answer: room_read shows it.",
      inputSchema: z.object({
        room: RoomId,
        message: z.string().min(1),
        images: Images,
        followUp: z.boolean().optional(),
      }),
    },
    ({ room, message, images, followUp }) =>
      answer(async ({ rooms }) => {
        const { sent, notes } = await rooms.send(room, message, toImages(images), followUp === true);
        const how = {
          closing: " The room is still closing: once it has, it opens again with this message.",
          reopened: " It reopened the room.",
          working: followUp
            ? " The manager reads it after its current answer."
            : " It joins the manager's current run.",
          idle: "",
        }[sent];
        return lines(`Sent to #${room}.${how}`, notes);
      }),
  );
  server.registerTool(
    "room_stop",
    {
      description:
        "Stop a room's work now: its manager's run, its sessions and the answers on their way. The room stays open, with its history and sandbox; your next message starts fresh work.",
      inputSchema: z.object({ room: RoomId }),
    },
    ({ room }) =>
      answer(async ({ rooms }) => {
        const stopped = await rooms.stop(room);
        if (!stopped) return `Nothing runs in #${room}.`;
        return stopped === "stopped"
          ? `Stopped #${room}.`
          : `#${room} is stopping; room_sessions shows when it's idle.`;
      }),
  );
  server.registerTool(
    "room_continue",
    {
      description:
        "Let the manager carry on from where its last run ended without an answer (an error, a stop, a restart), without a new message. room_read shows what it does.",
      inputSchema: z.object({ room: RoomId }),
    },
    ({ room }) =>
      answer(async ({ rooms }) =>
        (await rooms.continue(room)) === "answered"
          ? `#${room}'s manager has nothing to continue: its last run ended with an answer. room_send gives it the next step.`
          : `#${room}'s manager continues. Read its answer with room_read.`,
      ),
  );
  server.registerTool(
    "room_close",
    {
      description:
        "Close a room once its work has landed or been dropped: its manager, sessions and VM stop, and nothing is written to your repo. Its sandbox stays as it is for 32 days, then it's removed and the room can't open again: sandbox_push first what's worth keeping. Its history stays readable; room_reopen or room_send opens it again within the 32 days.",
      inputSchema: z.object({ room: RoomId }),
    },
    ({ room }) =>
      answer(async ({ rooms }) =>
        (await rooms.close(room))
          ? `Closing #${room}. Its sandbox stays for 32 days, then it's removed.`
          : `#${room} is already closed.`,
      ),
  );
  server.registerTool(
    "room_reopen",
    {
      description:
        "Return a closed room to the open rooms, with its history and sandbox, without sending anything. A room closed for 32 days can't open again: its sandbox is gone, so open a new room.",
      inputSchema: z.object({ room: RoomId }),
    },
    ({ room }) =>
      answer(async ({ rooms }) => {
        const reopened = await rooms.reopen(room);
        if (reopened === "closing") return `#${room} is still closing: it opens again once it has.`;
        return reopened ? `Reopened #${room}.` : `#${room} is open.`;
      }),
  );
}

const toImages = (images: { data: string; mimeType: string }[] | undefined): ImageContent[] =>
  (images ?? []).map(({ data, mimeType }) => ({ type: "image", data, mimeType }));

const lines = (first: string, notes: string[]) => [first, ...notes].join("\n");
