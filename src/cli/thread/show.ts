import { defineCommand } from "citty";
import { messageText } from "../../format.ts";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Show a thread's newest messages" },
  args: {
    thread: { type: "positional", required: true, description: "api/23 or 23" },
    ...json,
  },
  run: async ({ args }) => {
    for await (const messages of await (await client()).thread.watch({ id: args.thread })) {
      return print(messages, messages.map(messageText).join("\n\n") || "No messages.", args.json);
    }
  },
});
