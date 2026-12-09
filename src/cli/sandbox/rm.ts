import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "rm", description: "Remove a sandbox: its VM, clone and branch" },
  args: {
    id: { type: "positional", required: true, description: "Sandbox id: sb-4" },
    force: { type: "boolean", description: "Even with unmerged work" },
  },
  run: async ({ args }) => {
    await (await client()).sandbox.rm({ id: args.id, force: args.force ?? false });
    console.log(`Removed ${args.id}.`);
  },
});
