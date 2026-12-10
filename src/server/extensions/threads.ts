import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { address, messageText, threadLine } from "../../format.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

/** The threads the session is a member of: reading, searching and posting, and what their messages mean. */
export function threadTools(board: Board) {
  const self = (conversation: number) => board.sessionOf(conversation);
  /** `to`'s address, when the session is in that thread. */
  const own = async (conversation: number, to: string) => {
    const session = await self(conversation);
    const thread = await board.thread(to);
    if (!thread.members.includes(session.id)) throw new BoardError(`You aren't in ${address(thread)}.`);
    return address(thread);
  };

  return defineExtension({
    name: "board-threads",
    sections: [
      section("threads", () =>
        [
          "[api/23] author: notifications are messages from threads you're a member of. Answer with thread_send to that",
          "thread; nobody reads your final reply. A message without a mention reaches every member; @frontender-1",
          "reaches only them. To reach the manager, mention @manager in one of your threads: it's the only way. Mention",
          "@manager only for finished work, a decision you need or a blocker, never to acknowledge: it wakes the manager.",
          "thread_read reads back a page at a time; thread_list lists your threads and searches them.",
        ].join("\n"),
      ),
    ],
    tools: [
      defineTool({
        name: "thread_send",
        description:
          "Post in one of your threads (api/23). It reaches every member, or only those you @mention (@frontender-2, @manager).",
        parameters: obj({ thread: str(), text: str() }),
        execute: async ({ thread, text: message }, api) => {
          const author = (await self(api.conversationId)).id;
          return text(`Sent to ${await board.send(author, thread, message)}.`);
        },
      }),
      defineTool({
        name: "thread_read",
        description: "Read one of your threads: its newest 50 messages, oldest first; page 2 is the 50 before.",
        parameters: obj({ thread: str(), page: opt(int({ minimum: 1 })) }),
        execute: async ({ thread, page }, api) => {
          const { messages } = await board.messages(await own(api.conversationId, thread), page);
          return text(messages.map(messageText).join("\n\n") || "No messages.");
        },
      }),
      defineTool({
        name: "thread_list",
        description:
          "List your threads, newest activity first. With `query`, the messages in them where every word appears; `thread` narrows it to one.",
        parameters: obj({ query: opt(str()), thread: opt(str()) }),
        execute: async ({ query, thread }, api) => {
          const session = await self(api.conversationId);
          const threads = (await board.state()).threads.filter((known) => known.members.includes(session.id));
          if (query === undefined) {
            const newest = threads.toSorted((a, b) => b.updatedAt - a.updatedAt);
            return text(newest.map(threadLine).join("\n") || "No threads.");
          }
          const scope = thread === undefined ? threads.map(address) : [await own(api.conversationId, thread)];
          const found = await board.search(query, scope);
          return text(
            found.map(({ thread, message }) => `${thread}  ${messageText(message)}`).join("\n\n") || "No messages.",
          );
        },
      }),
    ],
  });
}
