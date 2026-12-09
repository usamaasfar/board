import { defineCommand } from "citty";
import { boardPath, startBoard } from "./setup.ts";

export default defineCommand({
  meta: { name: "open", description: "Start the board if needed, then open the TUI (the default)" },
  args: { path: { type: "positional", required: false, description: "board.yaml, or a directory with one" } },
  run: async ({ args }) => {
    if (!(await startBoard(await boardPath(args.path)))) process.exit(1);
    const { openTui } = await import("../tui/index.ts");
    await openTui();
  },
});
