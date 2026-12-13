import { existsSync } from "node:fs";
import { defineCommand } from "citty";
import { configFile } from "../config.ts";
import { client, ensureServer } from "./server.ts";
import { prepare } from "./setup.ts";

export default defineCommand({
  meta: { name: "open", description: "Open a workspace and watch it: by name, or a board.yaml (here by default)" },
  args: { workspace: { type: "positional", required: false, description: "A workspace's name, or a board.yaml" } },
  run: async ({ args }) => {
    await ensureServer();
    const known = (await client.list()).find((workspace) => workspace.name === args.workspace);
    const path = known?.file ?? args.workspace ?? process.env.BOARD_FILE ?? ".";
    if (!known && !existsSync(configFile(path))) {
      console.error(`No workspace "${path}", and no board.yaml there. \`board list\` shows the workspaces.`);
      process.exit(1);
    }
    const config = await prepare(path);
    if (!config) process.exit(1);
    const name = await client.open({ file: config.file });
    const { openTui } = await import("../tui/index.ts");
    await openTui(client, name);
  },
});
