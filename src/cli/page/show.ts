import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Print a page's markdown" },
  args: {
    path: { type: "positional", required: true, description: "design/product" },
    ...json,
  },
  run: async ({ args }) => {
    const found = await (await client()).page.show({ path: args.path });
    print(found, found.text, args.json);
  },
});
