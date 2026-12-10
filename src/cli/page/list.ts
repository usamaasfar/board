import { defineCommand } from "citty";
import { nodeLine, pageLine } from "../../format.ts";
import { pagesUnder } from "../../pages.ts";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "list", description: "List pages one level at a time; with -q, every page where the words appear" },
  args: {
    under: { type: "positional", required: false, description: "A path: design" },
    query: { type: "string", alias: "q", description: "Words that must all appear in the path, title or text" },
    ...json,
  },
  run: async ({ args }) => {
    const board = await client();
    if (args.query === undefined) {
      const nodes = pagesUnder((await snapshot(board)).pages, args.under);
      return print(nodes, nodes.map(nodeLine).join("\n") || "No pages.", args.json);
    }
    const pages = await board.page.search({ query: args.query, under: args.under });
    print(pages, pages.map(pageLine).join("\n") || "No pages.", args.json);
  },
});
