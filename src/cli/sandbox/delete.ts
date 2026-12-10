import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: {
    name: "delete",
    description: "Stop a sandbox's sessions, then delete its VM and clone; its branch in the repo stays",
  },
  args: {
    id: { type: "positional", required: true, description: "Sandbox id: sb-4" },
    force: { type: "boolean", description: "Even with work not pulled" },
  },
  run: async ({ args }) => {
    await (await client()).sandbox.delete({ id: args.id, force: args.force ?? false });
    console.log(`Deleted ${args.id}.`);
  },
});
