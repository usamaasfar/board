import { defineCommand } from "citty";
import { pageLine } from "../../format.ts";
import { client } from "../client.ts";
import { json, print, textOf } from "../output.ts";

export default defineCommand({
  meta: { name: "write", description: "Create a page, or replace its whole text" },
  args: {
    path: { type: "positional", required: true, description: "design/product" },
    text: { type: "string", alias: "d", required: true, description: "Markdown; - reads it from stdin" },
    ...json,
  },
  run: async ({ args }) => {
    const page = await (await client()).page.write({ path: args.path, text: await textOf(args.text) });
    print(page, pageLine(page), args.json);
  },
});
