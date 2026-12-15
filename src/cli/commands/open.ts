import { defineCommand } from "citty";
import { find, health, running } from "../boards.ts";

export default defineCommand({
  meta: { name: "open", description: "Watch a Board's rooms, tasks and pages in the terminal" },
  args: { name: { type: "positional", required: false, description: "A Board's name" } },
  run: async ({ args }) => {
    if (args.name === undefined) return watch();
    const reg = await find(args.name);
    if (!(await health(reg))) throw new Error(`${reg.name} isn't running. Run board start.`);
    const { openTui } = await import("../../tui/index.ts");
    await openTui(reg);
  },
});

/** `board open`: watches the one running Board, or the one the developer picks; says how to start one when none runs. */
async function watch(): Promise<void> {
  const boards = await running();
  if (!boards.length) return console.log("No Board is running. Start one with: board start <path>");
  const { openTui, pickBoard } = await import("../../tui/index.ts");
  const reg = boards.length === 1 ? boards[0] : await pickBoard(boards);
  if (reg) await openTui(reg);
}
