import { defineCommand } from "citty";
import { client, snapshot } from "./client.ts";
import { json, print } from "./output.ts";

export default defineCommand({
  meta: { name: "channel", description: "List the channels: threads and description" },
  args: json,
  run: async ({ args }) => {
    const { channels, threads } = await snapshot(await client());
    const width = Math.max(...channels.map((channel) => channel.name.length));
    const lines = channels.map((channel) => {
      const count = threads.filter((thread) => thread.channel === channel.name).length;
      const counted = `${count} thread${count === 1 ? "" : "s"}`.padEnd(10);
      return `#${channel.name.padEnd(width)}  ${counted}  ${channel.description}`.trimEnd();
    });
    print(channels, lines.join("\n"), args.json);
  },
});
