import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: {
    name: "merge",
    description: "Commit a sandbox's pending work, then merge its branch into the branch checked out in cwd",
  },
  args: {
    id: { type: "positional", required: true, description: "Sandbox id: sb-4" },
    message: { type: "string", alias: "m", description: "Message for the commit of pending work" },
  },
  run: async ({ args }) => {
    console.log(await (await client()).sandbox.merge({ id: args.id, message: args.message }));
  },
});
