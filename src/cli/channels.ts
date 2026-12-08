import { defineCommand } from "citty";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "channels", description: "List channels, from board.yaml" },
  args: json,
  run: async ({ args }) => {
    const { channels, threads } = await snapshot(await client());
    const lines = channels.map((channel) => {
      const count = threads.filter((thread) => thread.channel === channel.name).length;
      return `#${channel.name}  ${count} threads${channel.description ? `  ${channel.description}` : ""}`;
    });
    print(channels, lines.join("\n"), args.json);
  },
});
