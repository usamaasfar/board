import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import { messageText, taskCard, taskLine, threadLine } from "../../format.ts";
import { instructionPages } from "../../pages.ts";
import type { Board } from "../board.ts";
import { text } from "./output.ts";

/** What agents get to work with the board: threads to talk in, and read-only tasks. */
export function boardTools(board: Board) {
  const self = (conversation: number) => board.sessionOf(conversation);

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
          "Post in a thread (`<channel>/<n>`, as your input names it), or start a thread in a channel (`<channel>`). Only post to threads that exist or channels you were told about. You follow the thread from then on; `subscribe` adds sessions that should follow it too.",
        parameters: obj({ to: str(), text: str(), subscribe: opt(arr(str(), { description: "Session ids" })) }),
        execute: async ({ to, text: message, subscribe }, api) => {
          const author = (await self(api.conversationId)).id;
          return text(`Sent to ${await board.send(author, to, message, subscribe)}.`);
        },
      }),
      defineTool({
        name: "thread_read",
        description: "Read a thread's newest messages, oldest first.",
        parameters: obj({ thread: str() }),
        execute: async ({ thread }) =>
          text((await board.messages(thread)).map(messageText).join("\n\n") || "No messages."),
      }),
      defineTool({
        name: "thread_list",
        description: "List threads, newest activity first; optionally of one channel.",
        parameters: obj({ channel: opt(str()) }),
        execute: async ({ channel }) => {
          const threads = (await board.state()).threads
            .filter((thread) => channel === undefined || thread.channel === channel.replace(/^#/, ""))
            .toSorted((a, b) => b.updatedAt - a.updatedAt);
          return text(threads.map(threadLine).join("\n") || "No threads.");
        },
      }),
      defineTool({
        name: "thread_subscribe",
        description: "Follow a thread (get its new messages as input), or stop following it.",
        parameters: obj({ thread: str(), follow: bool() }),
        execute: async ({ thread, follow }, api) => {
          const where = await board.subscribe(thread, (await self(api.conversationId)).id, follow);
          return text(follow ? `Following ${where}.` : `No longer following ${where}.`);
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
