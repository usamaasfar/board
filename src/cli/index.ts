import { defineCommand } from "citty";
import dash from "./dash.ts";
import desk from "./desk.ts";
import login from "./login.ts";
import reload from "./reload.ts";
import restart from "./restart.ts";
import serve from "./serve.ts";
import start from "./start.ts";
import status from "./status.ts";
import stop from "./stop.ts";
import update from "./update.ts";
import { VERSION } from "./version.ts";
import view from "./view.ts";

const commands = {
  dash,
  desk,
  view,
  start,
  stop,
  restart,
  reload,
  update,
  login,
  status,
  serve,
};

export default defineCommand({
  meta: { name: "board", version: VERSION, description: "A workplace for AI agents." },
  subCommands: commands,
});
