import { defineCommand } from "citty";
import { find, health, reporting, running } from "../boards.ts";

export default defineCommand({
  meta: { name: "open", description: "Watch a running Board in the terminal" },
  args: { name: { type: "positional", required: true, description: "A Board's name" } },
  run: ({ args }) =>
    reporting(async () => {
      const reg = await find(args.name);
      if (!(await health(reg))) throw new Error(`${reg.name} isn't running. board start ${reg.file} starts it.`);
      const { openTui } = await import("../../tui/index.ts");
      await openTui(reg);
    }),
});

/** `board`: watches the one running Board, or the one the developer picks; says how to start one when none runs. */
export async function watch(): Promise<void> {
  const boards = await running();
  if (!boards.length) {
    console.log("No Board is running. Start one with: board start <path>");
    return;
  }
  const { openTui, pickBoard } = await import("../../tui/index.ts");
  const reg = boards.length === 1 ? boards[0]?.reg : await pickBoard(boards.map(({ reg }) => reg));
  if (reg) await openTui(reg);
}
