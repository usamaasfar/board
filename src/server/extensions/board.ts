import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { address, messageText, taskCard, taskLine, threadLine } from "../../format.ts";
import { instructionPages } from "../../pages.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

/** What agents get to work with the board: threads to talk in, and read-only tasks. */
export function boardTools(board: Board) {
  const self = (conversation: number) => board.sessionOf(conversation);
  /** `to`, when the session is in that thread. */
  const own = async (conversation: number, to: string) => {
    const session = await self(conversation);
    const thread = await board.thread(to);
    if (!thread.members.includes(session.id)) throw new BoardError(`You aren't in ${address(thread)}.`);
    return address(thread);
  };

  return defineExtension({
    name: "board",
    sections: [
      section("board", async ({ conversationId }) => {
        const session = await board.sessionOf(conversationId).catch(() => undefined);
        if (!session?.sandbox) return undefined;
        return [
          `You are ${session.id}, a session of the agent "${session.agent}" on a board, a workplace for AI agents.`,
          `You work in sandbox ${session.sandbox}: a Linux VM with your own clone of the repo, on branch board/${session.sandbox}.`,
          "Other sessions may work in it too. Commit there as you like; you can't push.",
          "Input that starts with [<thread>] <author> comes from a thread. Answer it only with thread_send to that",
          "thread: nobody in the thread reads your own final reply. Post when you have something to add, such as a",
          "result, a question or a blocker; otherwise end your turn. Any other input comes from the manager, who reads",
          "your final reply. Don't merge or push branches, or move tasks: the manager does.",
        ].join("\n");
      }),
      // Instructions from pages, read on every request so an edit reaches every session that uses them.
      section(
        "page-instructions",
        async ({ conversationId }) => {
          const session = await board.sessionOf(conversationId).catch(() => undefined);
          const agent = session && board.agentOf(session);
          if (!agent) return undefined;
          const texts = await Promise.all(
            instructionPages(agent).map((path) => board.page(path).catch(() => undefined)),
          );
          return (
            texts
              .map((found) => found?.text.trim())
              .filter(Boolean)
              .join("\n\n") || undefined
          );
        },
        { tag: false },
      ),
    ],
    tools: [
      defineTool({
        name: "thread_send",
        description:
          "Post in one of your threads (api/23). It reaches every member, or only the sessions you @mention (@frontender-2).",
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
          if (query === undefined)
            return text(
              threads
                .toSorted((a, b) => b.updatedAt - a.updatedAt)
                .map(threadLine)
                .join("\n") || "No threads.",
            );
          const scope = thread === undefined ? threads.map(address) : [await own(api.conversationId, thread)];
          const found = await board.search(query, scope);
          return text(
            found.map(({ thread, message }) => `${thread}  ${messageText(message)}`).join("\n\n") || "No messages.",
          );
        },
      }),
      defineTool({
        name: "task_list",
        description: "List the board's tasks: id, status, title and assignees.",
        parameters: obj({}),
        execute: async () => text((await board.state()).tasks.map(taskLine).join("\n") || "No tasks."),
      }),
      defineTool({
        name: "task_show",
        description: "Show a task in full.",
        parameters: obj({ id: str() }),
        execute: async ({ id }) => text(taskCard(await board.task(id))),
      }),
    ],
  });
}
