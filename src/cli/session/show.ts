import { defineCommand } from "citty";
import { type Item, transcript } from "../../transcript.ts";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Read a session's transcript: its newest 50 entries; --page 2 the 50 before" },
  args: {
    id: { type: "positional", required: true, description: "Session id" },
    page: { type: "string", description: "Which page: 2 is the 50 entries before the newest" },
    ...json,
  },
  run: async ({ args }) => {
    const view = await (await client()).session.show({ id: args.id, page: Number(args.page ?? 1) });
    print(view, transcript(view).items.flatMap(render).join("\n\n") || "Nothing yet.", args.json);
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
