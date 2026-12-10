import { homedir } from "node:os";
import { defineCommand } from "citty";
import { json, print } from "./output.ts";
import { lastBoard, runningBoard } from "./server-process.ts";

export default defineCommand({
  meta: { name: "status", description: "Whether the board runs, and which board.yaml; exits 1 when stopped" },
  args: json,
  run: async ({ args }) => {
    const file = await runningBoard();
    if (file) return print({ running: true, file }, `running  ${short(file)}`, args.json);
    const last = await lastBoard();
    print({ running: false, last }, `stopped${last ? `  last: ${short(last)}` : ""}`, args.json);
    process.exit(1);
  },
});

const short = (path: string) => path.replace(homedir(), "~");
