import { defineCommand } from "citty";
import { address } from "../../format.ts";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "delete", description: "Delete a thread and its messages; its members hear of it" },
  args: { thread: { type: "positional", required: true, description: "api/23 or 23" } },
  run: async ({ args }) => {
    const thread = await (await client()).thread.delete({ id: args.thread });
    console.log(`Deleted ${address(thread)}.`);
  },
});
