import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { taskLine } from "../board/format.ts";
import { answerLine, roomLine } from "./rooms/read.ts";
import type { Answer } from "./server.ts";

/** How many closed rooms `view` names. */
const CLOSED_SHOWN = 10;

/** The Board at a glance, for a coding agent that's new to it: where to start. */
export function viewTool(server: McpServer, answer: Answer) {
  server.registerTool(
    "view",
    {
      description:
        "Start here: the Board's open rooms, what each is doing and what needs you, and the outstanding tasks.",
      inputSchema: z.object({}),
    },
    () =>
      answer(async ({ config, overview, rooms, history, tasks }) => {
        const board = await overview.board();
        const open = board.rooms.filter((room) => room.closedAt === undefined).toReversed();
        const closed = board.rooms.filter((room) => room.closedAt !== undefined).toReversed();
        const roomLines = await Promise.all(
          open.map(async (room) => {
            const said = answerLine(await history.latest({ room: await rooms.get(room.id) }));
            return said ? `${roomLine(room)}\n   ${said}` : roomLine(room);
          }),
        );
        const outstanding = await tasks.outstanding();
        const more = closed.length > CLOSED_SHOWN ? `, and ${closed.length - CLOSED_SHOWN} more` : "";
        return [
          `${config.name}  ${config.cwd}`,
          "",
          "Open rooms:",
          ...(roomLines.length ? roomLines : ["(none) room_create opens one."]),
          ...(closed.length
            ? [
                "",
                `Closed: ${closed
                  .slice(0, CLOSED_SHOWN)
                  .map((room) => `#${room.id} ${room.title}`)
                  .join(", ")}${more}`,
              ]
            : []),
          "",
          "Outstanding tasks:",
          ...(outstanding.length ? outstanding.map(taskLine) : ["(none)"]),
        ].join("\n");
      }),
  );
}
