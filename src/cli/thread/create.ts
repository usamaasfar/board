import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print, textOf } from "../output.ts";

export default defineCommand({
  meta: { name: "create", description: "Start a thread in a channel with your first message; prints its address" },
  args: {
    channel: { type: "positional", required: true, description: "A channel: api" },
    text: { type: "positional", required: true, description: "The first message; - reads it from stdin" },
    assign: { type: "string", alias: "a", description: "Sessions in it from the start: frontender-2,reviewer-1" },
    ...json,
  },
  run: async ({ args }) => {
    const members = args.assign === undefined ? [] : names([args.assign]);
    const result = await (await client()).thread.create({
      channel: args.channel,
      text: await textOf(args.text),
      members,
    });
    print(result, result.thread, args.json);
  },
});
