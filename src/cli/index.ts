import { defineCommand } from "citty";
import list from "./list.ts";
import login from "./login.ts";
import open from "./open.ts";
import serve from "./serve.ts";
import stop from "./stop.ts";
import update from "./update.ts";
import { VERSION } from "./version.ts";

export const commands = { open, list, stop, login, update, serve };

export default defineCommand({
  meta: { name: "board", version: VERSION, description: "A workspace for coding agents." },
  subCommands: commands,
});
