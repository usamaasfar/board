import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "rm", description: "Remove a workspace: its worktree and branch" },
  args: {
    id: { type: "positional", required: true, description: "Workspace id: ws-4" },
    force: { type: "boolean", description: "Even with unmerged work" },
  },
  run: async ({ args }) => {
    await (await client()).ws.rm({ id: args.id, force: args.force ?? false });
    console.log(`Removed ${args.id}.`);
  },
});
