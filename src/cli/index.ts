import { defineCommand } from "citty";

/** `board <command>`: manages the Boards on this machine. Operating on a Board's work is MCP's. */
export default defineCommand({
  meta: { name: "board", description: "A persistent workspace for coding agents" },
  subCommands: {
    start: () => import("./commands/start.ts").then((module) => module.default),
    open: () => import("./commands/open.ts").then((module) => module.default),
    stop: () => import("./commands/stop.ts").then((module) => module.default),
    status: () => import("./commands/status.ts").then((module) => module.default),
    reload: () => import("./commands/reload.ts").then((module) => module.default),
    restart: () => import("./commands/restart.ts").then((module) => module.default),
    models: () => import("./commands/models.ts").then((module) => module.default),
    login: () => import("./commands/login.ts").then((module) => module.default),
    logout: () => import("./commands/logout.ts").then((module) => module.default),
    version: () => import("./commands/version.ts").then((module) => module.default),
    update: () => import("./commands/update.ts").then((module) => module.default),
    serve: () => import("./commands/serve.ts").then((module) => module.default),
  },
});
