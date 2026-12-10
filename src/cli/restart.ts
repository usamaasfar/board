import { defineCommand } from "citty";
import { lastBoard } from "./server-process.ts";
import { startBoard } from "./setup.ts";

export default defineCommand({
  meta: { name: "restart", description: "Stop the board, then start it again" },
  run: async () => {
    const file = (await lastBoard())?.file;
    if (!file) {
      console.error("No board started yet. Run `board start`.");
      process.exit(1);
    }
    if (!(await startBoard(file, { restart: true }))) process.exit(1);
  },
});
