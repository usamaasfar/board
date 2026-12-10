import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "diff", description: "What a sandbox changed since it started, uncommitted work included" },
  args: {
    id: { type: "positional", required: true, description: "Sandbox id: sb-4" },
    stat: { type: "boolean", description: "Only a summary per file" },
  },
  run: async ({ args }) => {
    const paths = args._.slice(1);
    console.log(await (await client()).sandbox.diff({ id: args.id, paths, stat: args.stat ?? false }));
  },
});
