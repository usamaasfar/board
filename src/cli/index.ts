import { defineCommand } from "citty";
import agent from "./agent.ts";
import channel from "./channel.ts";
import dash from "./dash.ts";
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
import update from "./update.ts";
import wait from "./wait.ts";

export const commands = {
  dash,
  start,
  stop,
  restart,
  update,
  status,
  agent,
  channel,
  task,
  session,
  thread,
  page,
  sandbox,
  send,
  wait,
  serve,
};

export default defineCommand({
  meta: { name: "board", description: "A workplace for AI agents." },
  subCommands: commands,
});
