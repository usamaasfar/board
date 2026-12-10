import { defineCommand } from "citty";
import type { Board } from "../contract/index.ts";
import { address } from "../format.ts";
import { client } from "./client.ts";
import { durationOf, json, pageOf, paging, print, timeOf } from "./output.ts";
import { line, scoped } from "./thread/list.ts";

export default defineCommand({
  meta: { name: "inbox", description: "Thread messages that mention @manager, newest first" },
  args: {
    query: { type: "positional", required: false, description: "Words that must all appear in a message" },
    channel: { type: "string", alias: "c", description: "Only this channel's threads" },
    thread: { type: "string", alias: "t", description: "Only this thread: api/23" },
    author: { type: "string", alias: "a", description: "Only from this session, or any session of this agent" },
    after: { type: "string", description: "Sent after: 30m, 2d, 2026-12-01" },
    before: { type: "string", description: "Sent before: 2w, 2026-12-01" },
    wait: {
      type: "string",
      description: "Wait for the next mention and print it; at most this long (15m), then exit 1",
    },
    ...paging,
    ...json,
  },
  run: async ({ args }) => {
    const board = await client();
    // A bare `--wait` is "", which waits as long as it takes.
    const waiting = args.wait !== undefined;
    const after = waiting ? Date.now() : args.after === undefined ? -Infinity : timeOf(args.after);
    const before = args.before === undefined ? Infinity : timeOf(args.before);
    const signal = args.wait ? AbortSignal.timeout(durationOf(args.wait)) : undefined;
    /** The mentions the flags ask for in `state`. */
    const inbox = async (state: Board) => {
      // A thread with nothing new since `after` has no mention since then: only the others are searched.
      const threads = scoped(state, args)
        .filter((thread) => thread.updatedAt > after)
        .map(address);
      const found = await board.thread.search({ query: args.query, threads, mentioning: "manager" });
      return found.filter(
        ({ message }) =>
          message.at > after &&
          message.at < before &&
          (args.author === undefined || from(state, message.author, args.author)),
      );
    };
    try {
      // Every message changes its thread's `updatedAt`, so the board's watch wakes on each one.
      for await (const state of await board.board(undefined, { signal })) {
        const found = await inbox(state);
        if (waiting && !found.length) continue;
        const { items, more } = pageOf(found, args);
        const lines = items.map(
          ({ thread, message }) => `${thread}  ${message.author}  ${time(message.at)}  ${line(message.text)}`,
        );
        return print(items, [...lines, more].filter(Boolean).join("\n") || "No mentions.", args.json);
      }
    } catch (error) {
      if (!signal?.aborted) throw error;
      console.error("No mention yet.");
      process.exit(1);
    }
  },
});

/** Whether `author` is the session `who`, or a session of the agent `who`. */
function from(board: Board, author: string, who: string): boolean {
  return author === who || board.sessions.some((session) => session.id === author && session.agent === who);
}

/** Today's times as `10:42`, older ones with their date. */
function time(at: number): string {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return today ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString();
}
