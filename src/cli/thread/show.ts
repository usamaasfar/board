import { defineCommand } from "citty";
import { address, messageText } from "../../format.ts";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Read a thread: its newest 50 messages, oldest first; --page 2 the 50 before" },
  args: {
    thread: { type: "positional", required: true, description: "api/23 or 23" },
    page: { type: "string", description: "Which page: 2 is the 50 before the newest" },
    ...json,
  },
  run: async ({ args }) => {
    const page = Number(args.page ?? 1);
    const { thread, messages } = await (await client()).thread.show({ id: args.thread, page });
    const pages = Math.max(1, Math.ceil(thread.messages / 50));
    if (page > pages) {
      console.error(`${address(thread)} has ${pages} page${pages > 1 ? "s" : ""}.`);
      process.exit(1);
    }
    const members = thread.members.join(", ") || "no members";
    const head = `${address(thread)}  ${members}  ·  ${thread.messages} messages, page ${page} of ${pages}`;
    print({ thread, messages }, [head, ...messages.map(messageText)].join("\n\n"), args.json);
  },
});
