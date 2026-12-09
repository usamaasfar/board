import { homedir } from "node:os";
import { defineCommand } from "citty";
import { connect } from "../client.ts";
import { snapshot } from "./client.ts";
import { json, print } from "./output.ts";
import { lastBoard, runningBoard } from "./server-process.ts";

export default defineCommand({
  meta: { name: "status", description: "Which board runs, and what's in it" },
  args: json,
  run: async ({ args }) => {
    const file = await runningBoard();
    if (!file) {
      const last = await lastBoard();
      print({ running: false, last }, `No board runs.${last ? ` Last: ${short(last)}` : ""}`, args.json);
      process.exit(1);
    }
    const board = await snapshot(connect());
    const busy = new Set(board.busy);
    const statuses = board.statuses.map(
      (status) => `${board.tasks.filter((task) => task.status === status.name).length} ${status.name}`,
    );
    const lines = [
      `${board.name}  ${short(file)}`,
      `tasks       ${board.tasks.length ? statuses.join(" · ") : "none"}`,
      `sessions    ${board.sessions.length ? `${busy.size} working · ${board.sessions.length - busy.size} idle` : "none"}`,
      `sandboxes   ${board.sandboxes.length ? `${board.runningSandboxes.length} running · ${board.sandboxes.length - board.runningSandboxes.length} stopped` : "none"}`,
      `threads     ${board.threads.length || "none"}`,
      `pages       ${board.pages.length || "none"}`,
    ];
    print({ running: true, file, ...board }, lines.join("\n"), args.json);
  },
});

const short = (path: string) => path.replace(homedir(), "~");
