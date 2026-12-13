import { defineCommand } from "citty";
import login, { logout } from "./commands/login.ts";
import open from "./commands/open.ts";
import serve from "./commands/serve.ts";
import start, { restart } from "./commands/start.ts";
import status from "./commands/status.ts";
import stop, { reload } from "./commands/stop.ts";
import update from "./commands/update.ts";
import version from "./commands/version.ts";
import { VERSION } from "./version.ts";

export default defineCommand({
  meta: {
    name: "board",
    version: VERSION,
    description: "A persistent workspace for coding agents. Without a command, watches the running Board.",
  },
  subCommands: { start, stop, restart, reload, status, open, login, logout, update, version, serve },
});
