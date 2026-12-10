import { defineCommand } from "citty";
import { client } from "../client.ts";
import { textOf } from "../output.ts";

export default defineCommand({
  meta: { name: "send", description: "Post in a thread: every member gets it, or only the sessions it @mentions" },
  args: {
    thread: { type: "positional", required: true, description: "api/23 or 23" },
    text: { type: "positional", required: true, description: "The message; - reads it from stdin" },
  },
  run: async ({ args }) => {
    const { thread } = await (await client()).thread.send({ thread: args.thread, text: await textOf(args.text) });
    console.log(thread);
  },
});
