import * as z from "zod";
import type { Board } from "../board/board.ts";
import { pageLines } from "./pages.ts";
import { roomLines } from "./rooms.ts";
import type { Register } from "./server.ts";
import { taskLines } from "./tasks.ts";

export async function view(board: Pick<Board, "overview">) {
  const { rooms, tasks, pages } = await board.overview();
  const paths = pageLines(pages);
  return `Rooms\n${roomLines(rooms)}\n\nTasks\n${taskLines(tasks)}\n\nPages\n${paths}`;
}

export function viewTool(register: Register) {
  register(
    "view",
    {
      description:
        "What is on the Board now: its rooms with their sandbox state and workers, its tasks, and its pages. Start here.",
      inputSchema: z.object({}),
    },
    view,
  );
}
