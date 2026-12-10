import { defineCommand } from "citty";
import { type Item, lastText, transcript } from "../../transcript.ts";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Show a session's last answer, or its transcript with --full" },
  args: {
    id: { type: "positional", required: true, description: "Session id" },
    full: { type: "boolean", alias: "f", description: "The whole transcript (its newest entries)" },
    ...json,
  },
  run: async ({ args }) => {
    for await (const view of await (await client()).session.watch({ id: args.id })) {
      const text = args.full ? transcript(view).items.flatMap(render).join("\n\n") : lastText(view);
      return print(view, text || "Nothing yet.", args.json);
    }
  },
});

function render(item: Item): string[] {
  switch (item.kind) {
    case "input":
      return [`> ${[item.by, item.where].filter(Boolean).join(" · ")}\n> ${item.text.replaceAll("\n", "\n> ")}`];
    case "thinking":
      return [];
    case "text":
      return [item.text];
    case "tool": {
      const lines = item.output.trimEnd().split("\n").filter(Boolean);
      const shown = lines.length > 8 ? [`… ${lines.length - 8} more lines`, ...lines.slice(-8)] : lines;
      const mark = item.status === "error" ? "! " : "";
      return [[`$ ${item.name} ${item.summary}`, ...shown.map((line) => `  ${mark}${line}`)].join("\n")];
    }
    case "error":
      return [`! ${item.text}`];
    case "compacted":
      return ["(context compacted)"];
  }
}
