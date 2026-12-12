import { homedir } from "node:os";
import { defineCommand } from "citty";
import { client, ensureServer } from "./server.ts";
import { newer } from "./version.ts";

export default defineCommand({
  meta: { name: "list", description: "List the workspaces, open or stopped" },
  run: async () => {
    await ensureServer();
    const [workspaces, available] = await Promise.all([client.list(), newer()]);
    if (!workspaces.length) console.log("No workspaces yet. Open one with `board open` where its board.yaml is.");
    for (const { name, file, open } of workspaces)
      console.log(`${open ? "open   " : "stopped"}  ${name}  ${file.replace(homedir(), "~")}`);
    if (available) console.log(`\nboard ${available} is available: board update`);
  },
});
