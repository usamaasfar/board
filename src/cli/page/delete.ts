import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "delete", description: "Delete a page; the pages under it stay" },
  args: { path: { type: "positional", required: true, description: "design/product" } },
  run: async ({ args }) => {
    await (await client()).page.delete({ path: args.path });
    console.log(`Deleted ${args.path}.`);
  },
});
