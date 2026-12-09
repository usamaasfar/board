import { defineCommand } from "citty";
import { boardPath, startBoard } from "./setup.ts";

export default defineCommand({
  meta: { name: "start", description: "Check board.yaml, sign in where needed, and start the board in the background" },
  args: { path: { type: "positional", required: false, description: "board.yaml, or a directory with one" } },
  run: async ({ args }) => {
    if (!(await startBoard(await boardPath(args.path)))) process.exit(1);
  },
});
