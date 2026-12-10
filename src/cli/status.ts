import { homedir } from "node:os";
import { defineCommand } from "citty";
import { home } from "../paths.ts";
import { json, print } from "./output.ts";
import { type Current, lastBoard, runningBoard } from "./server-process.ts";

export default defineCommand({
  meta: {
    name: "status",
    description: "Whether a board runs: its name and board.yaml, and the home it runs in; exits 1 when stopped",
  },
  args: json,
  run: async ({ args }) => {
    const running = await runningBoard();
    if (running) return print({ running: true, ...running, home: home.dir }, describe("running", running), args.json);
    const last = await lastBoard();
    print({ running: false, last, home: home.dir }, describe("stopped", last), args.json);
    process.exit(1);
  },
});

/** `running  mdsite  ~/work/mdsite/board.yaml`, then the home when it isn't the usual one. */
function describe(state: string, board: Current | undefined): string {
  const where = home.dir === `${homedir()}/.board` ? "" : `\nhome     ${short(home.dir)}`;
  if (!board) return `${state}${where}`;
  return `${state}  ${board.name}  ${short(board.file)}${state === "stopped" ? "  (last)" : ""}${where}`;
}

const short = (path: string) => path.replace(homedir(), "~");
