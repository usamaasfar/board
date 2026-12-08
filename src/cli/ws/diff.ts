import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "diff", description: "What a workspace changed since it started, uncommitted work included" },
  args: {
    id: { type: "positional", required: true, description: "Workspace id: ws-4" },
    stat: { type: "boolean", description: "Only a summary per file" },
  },
  run: async ({ args }) => {
    console.log(await (await client()).ws.diff({ id: args.id, stat: args.stat ?? false }));
  },
});
