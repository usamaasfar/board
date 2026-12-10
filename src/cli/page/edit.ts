import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, print, textOf } from "../output.ts";

export default defineCommand({
  meta: {
    name: "edit",
    description: "Replace text in a page: each --old must appear exactly once; pairs repeat and save as one version",
  },
  args: {
    path: { type: "positional", required: true, description: "design/product" },
    old: { type: "string", required: true, description: "Text to replace; - reads it from stdin" },
    new: { type: "string", required: true, description: "What it becomes; - reads it from stdin" },
    ...json,
  },
  run: async ({ args, rawArgs }) => {
    // citty keeps only the last of a repeated flag; the pairs come from the raw arguments, in order.
    const values = (flag: string) => rawArgs.flatMap((arg, i) => (arg === flag ? [rawArgs[i + 1] ?? ""] : []));
    const olds = values("--old");
    const news = values("--new");
    if (olds.length !== news.length) {
      console.error("Give each --old its --new.");
      process.exit(1);
    }
    const edits = await Promise.all(
      olds.map(async (old, i) => ({ old: await textOf(old), new: await textOf(news[i] ?? "") })),
    );
    const page = await (await client()).page.edit({ path: args.path, edits });
    print(page, `${page.path}  edited`, args.json);
  },
});
