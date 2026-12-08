import { defineCommand } from "citty";
import { lastText, type Part, parts } from "../../transcript.ts";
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
      const text = args.full ? parts(view).map(render).join("\n\n") : lastText(view);
      return print(view, text || "Nothing yet.", args.json);
    }
  },
});

function render(part: Part): string {
  switch (part.kind) {
    case "input":
      return `> ${part.text.replaceAll("\n", "\n> ")}`;
    case "text":
      return part.text;
    case "call":
      return `$ ${part.name} ${part.summary}`;
    case "output": {
      const lines = part.text.trimEnd().split("\n");
      const shown = lines.length > 8 ? [`… ${lines.length - 8} more lines`, ...lines.slice(-8)] : lines;
      return shown.map((line) => `  ${part.error ? "! " : ""}${line}`).join("\n");
    }
  }
}
