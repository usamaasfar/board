import { defineCommand } from "citty";
import agent from "./agent.ts";
import channel from "./channel.ts";
import dash from "./dash.ts";
import inbox from "./inbox.ts";
import login from "./login.ts";
import page from "./page/index.ts";
import reload from "./reload.ts";
import restart from "./restart.ts";
import sandbox from "./sandbox/index.ts";
import serve from "./serve.ts";
import session from "./session/index.ts";
import start from "./start.ts";
import status from "./status.ts";
import stop from "./stop.ts";
import task from "./task/index.ts";
import thread from "./thread/index.ts";
import update from "./update.ts";
import { VERSION } from "./version.ts";

export const commands = {
  dash,
  start,
  stop,
  restart,
  reload,
  update,
  login,
  status,
  agent,
  channel,
  task,
  session,
  thread,
  inbox,
  page,
  sandbox,
  serve,
};

export default defineCommand({
  meta: { name: "board", version: VERSION, description: "A workplace for AI agents." },
  subCommands: commands,
});
