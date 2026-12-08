import { defineCommand } from "citty";
import serve from "./serve.ts";
import stop from "./stop.ts";
import task from "./task/index.ts";
import tui from "./tui.ts";
import workers from "./workers.ts";

export default defineCommand({
  meta: { name: "board", description: "A workplace for AI agents." },
  default: "tui",
  subCommands: { tui, task, workers, serve, stop },
});
