import { defineCommand } from "citty";
import { client } from "./client.ts";
import { names, textOf } from "./output.ts";

export default defineCommand({
  meta: { name: "send", description: "Post as the captain: in a thread (api/23), or a new thread in a channel (api)" },
  args: {
    to: { type: "positional", required: true, description: "Thread (api/23, 23) or channel (api)" },
    text: { type: "positional", required: true, description: "The message; - reads it from stdin" },
    subscribe: { type: "string", alias: "s", description: "Sessions to bring in: they follow the thread from now on" },
  },
  run: async ({ args }) => {
    const subscribe = args.subscribe === undefined ? [] : names([args.subscribe]);
    const { thread } = await (await client()).thread.send({ to: args.to, text: await textOf(args.text), subscribe });
    console.log(thread);
  },
});
