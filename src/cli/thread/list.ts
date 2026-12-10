import { defineCommand } from "citty";
import type { Board, Thread } from "../../contract/index.ts";
import { address, threadLine } from "../../format.ts";
import { client, snapshot } from "../client.ts";
import { json, pageOf, paging, print, timeOf } from "../output.ts";

export default defineCommand({
  meta: { name: "list", description: "List threads, newest activity first; with text, the messages that match" },
  args: {
    query: { type: "positional", required: false, description: "Words that must all appear in a message" },
    channel: { type: "string", alias: "c", description: "Only this channel's threads" },
    thread: { type: "string", alias: "t", description: "Only this thread: api/23" },
    assignee: { type: "string", alias: "a", description: "Only threads this session is in" },
    after: { type: "string", description: "Active after: 2d, 2026-12-01" },
    before: { type: "string", description: "Active before: 2w, 2026-12-01" },
    ...paging,
    ...json,
  },
  run: async ({ args }) => {
    const board = await client();
    const after = args.after === undefined ? -Infinity : timeOf(args.after);
    const before = args.before === undefined ? Infinity : timeOf(args.before);
    const threads = scoped(await snapshot(board), args).filter(
      (thread) => thread.updatedAt > after && thread.updatedAt < before,
    );
    if (args.query === undefined) {
      const { items, more } = pageOf(
        threads.toSorted((a, b) => b.updatedAt - a.updatedAt),
        args,
      );
      return print(items, [...items.map(threadLine), more].filter(Boolean).join("\n") || "No threads.", args.json);
    }
    const found = (await board.thread.search({ query: args.query, threads: threads.map(address) })).filter(
      ({ message }) => message.at > after && message.at < before,
    );
    const { items, more } = pageOf(found, args);
    const lines = items.map(({ thread, message }) => `${thread}  ${message.author}  ${line(message.text)}`);
    print(items, [...lines, more].filter(Boolean).join("\n") || "No messages.", args.json);
  },
});

/** The threads `-c`, `-t` and `-a` leave. */
export function scoped({ threads }: Board, args: { channel?: string; thread?: string; assignee?: string }): Thread[] {
  const [channel, number] = (args.thread ?? "").replace(/^#/, "").split("/");
  return threads.filter(
    (thread) =>
      (args.channel === undefined || thread.channel === args.channel.replace(/^#/, "")) &&
      (args.thread === undefined || String(thread.id) === (number ?? channel)) &&
      (args.assignee === undefined || thread.members.includes(args.assignee)),
  );
}

/** A message on one line, cut to fit a terminal. */
export const line = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 100 ? `${flat.slice(0, 99)}…` : flat;
};
