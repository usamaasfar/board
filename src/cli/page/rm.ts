import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "rm", description: "Remove a page; the pages under it stay" },
  args: { path: { type: "positional", required: true, description: "design/product" } },
  run: async ({ args }) => {
    await (await client()).page.rm({ path: args.path });
    console.log(`Removed ${args.path}.`);
  },
});
