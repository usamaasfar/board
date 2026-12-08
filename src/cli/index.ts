import { defineCommand } from "citty";
import agents from "./agents.ts";
import channels from "./channels.ts";
import send from "./send.ts";
import serve from "./serve.ts";
import session from "./session/index.ts";
import stop from "./stop.ts";
import task from "./task/index.ts";
import thread from "./thread/index.ts";
import tui from "./tui.ts";
import wait from "./wait.ts";
import ws from "./ws/index.ts";

export default defineCommand({
  meta: { name: "board", description: "A workplace for AI agents." },
  default: "tui",
  subCommands: { tui, task, session, wait, send, thread, channels, ws, agents, serve, stop },
});
