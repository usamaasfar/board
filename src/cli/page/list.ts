import { defineCommand } from "citty";
import { pageLine } from "../../format.ts";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "ls", alias: "list", description: "List pages, or the pages under a path" },
  args: {
    under: { type: "positional", required: false, description: "A path: design" },
    ...json,
  },
  run: async ({ args }) => {
    const { pages } = await snapshot(await client());
    const { under } = args;
    const matches = pages.filter(
      (page) => under === undefined || page.path === under || page.path.startsWith(`${under}/`),
    );
    print(matches, matches.map(pageLine).join("\n") || "No pages.", args.json);
  },
});
