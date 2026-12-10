import { homedir } from "node:os";
import { defineCommand } from "citty";
import { home } from "../paths.ts";
import { json, print } from "./output.ts";
import { type Current, lastBoard, runningBoard } from "./server-process.ts";
import { newer, VERSION } from "./version.ts";

export default defineCommand({
  meta: {
    name: "status",
    description: "Whether a board runs, its name and board.yaml, and board's version; exits 1 when stopped",
  },
  args: json,
  run: async ({ args }) => {
    const [running, available] = await Promise.all([runningBoard(), newer()]);
    const board = running ?? (await lastBoard());
    const data = { running: !!running, ...board, home: home.dir, version: VERSION, available };
    print(data, describe(running ? "running" : "stopped", board, available), args.json);
    if (!running) process.exit(1);
  },
});

/**
 * `running  mdsite  ~/work/mdsite/board.yaml`, the home when it isn't the usual one, then the version, and a newer one
 * when there is: `board 0.1.0 · 0.2.0 available: board update`.
 */
function describe(state: string, board: Current | undefined, available: string | undefined): string {
  const which = board ? `  ${board.name}  ${short(board.file)}${state === "stopped" ? "  (last)" : ""}` : "";
  const where = home.dir === `${homedir()}/.board` ? [] : [`home     ${short(home.dir)}`];
  const version = `board ${VERSION}${available ? `  ·  ${available} available: board update` : ""}`;
  return [`${state}${which}`, ...where, version].join("\n");
}

const short = (path: string) => path.replace(homedir(), "~");
