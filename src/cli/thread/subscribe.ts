import { defineCommand } from "citty";
import { client } from "../client.ts";
import { names } from "../output.ts";

const args = {
  thread: { type: "positional", required: true, description: "api/23 or 23" },
  sessions: { type: "positional", required: true, description: "Session ids" },
} as const;

function command(follow: boolean) {
  return defineCommand({
    meta: {
      name: follow ? "sub" : "unsub",
      description: follow ? "Make sessions follow a thread" : "Make sessions stop following a thread",
    },
    args,
    run: async ({ args }) => {
      const board = await client();
      for (const session of names([args.sessions, ...args._.slice(2)])) {
        const { thread } = await board.thread.subscribe({ thread: args.thread, session, follow });
        console.log(follow ? `${session} follows ${thread}.` : `${session} no longer follows ${thread}.`);
      }
    },
  });
}

export const subscribe = command(true);
export const unsubscribe = command(false);
