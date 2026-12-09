import { defineCommand } from "citty";
import agents from "./agents.ts";
import channels from "./channels.ts";
import open from "./open.ts";
import page from "./page/index.ts";
import restart from "./restart.ts";
import sandbox from "./sandbox/index.ts";
import send from "./send.ts";
import serve from "./serve.ts";
import session from "./session/index.ts";
import start from "./start.ts";
import status from "./status.ts";
import stop from "./stop.ts";
import task from "./task/index.ts";
import thread from "./thread/index.ts";
import wait from "./wait.ts";

export const commands = {
  open,
  start,
  restart,
  stop,
  status,
  task,
  session,
  wait,
  send,
  thread,
  channels,
  page,
  sandbox,
  agents,
  serve,
};

export default defineCommand({
  meta: { name: "board", description: "A workplace for AI agents." },
  default: "open",
  subCommands: commands,
});
