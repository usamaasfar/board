import { defineCommand } from "citty";
import { client, stopServer } from "./server.ts";

export default defineCommand({
  meta: { name: "stop", description: "Stop a workspace, or the server with every workspace" },
  args: { workspace: { type: "positional", required: false, description: "A workspace's name" } },
  run: async ({ args }) => {
    if (args.workspace === undefined) return console.log((await stopServer()) ? "Stopped." : "No server runs.");
    await client.stop({ workspace: args.workspace }).catch((error: Error) => {
      console.error(error.message);
      process.exit(1);
    });
    console.log(`Stopped ${args.workspace}.`);
  },
});
