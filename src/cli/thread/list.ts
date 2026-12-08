import { defineCommand } from "citty";
import { threadLine } from "../../format.ts";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "ls", alias: "list", description: "List threads, newest activity first" },
  args: {
    channel: { type: "positional", required: false, description: "Only this channel's threads" },
    ...json,
  },
  run: async ({ args }) => {
    const channel = args.channel?.replace(/^#/, "");
    const { threads } = await snapshot(await client());
    const matches = threads
      .filter((thread) => channel === undefined || thread.channel === channel)
      .toSorted((a, b) => b.updatedAt - a.updatedAt);
    print(matches, matches.map(threadLine).join("\n") || "No threads.", args.json);
  },
});
