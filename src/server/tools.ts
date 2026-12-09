import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import type { Session } from "../contract/index.ts";
import { messageText, pageLine, taskCard, taskLine, threadLine } from "../format.ts";
import { access, canRead, canWrite, instructionPages, PAGES_EXTENSION, SKILLS_EXTENSION, skillPath } from "../pages.ts";
import type { Board } from "./board.ts";
import { BoardError } from "./errors.ts";

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** What agents get to work with the board: threads to talk in, and read-only tasks. */
export function boardTools(board: Board) {
  const self = (conversation: number) => board.sessionOf(conversation);

  return defineExtension({
    name: "board",
    sections: [
      section("board", async ({ conversationId }) => {
        const session = await board.sessionOf(conversationId).catch(() => undefined);
        if (!session) return undefined;
        const where = session.workspace ? `workspace ${session.workspace}, on its own git branch` : "the board's cwd";
        return [
          `You are ${session.id}, a session of the agent "${session.agent}" on a board, a workplace for AI agents.`,
          `You work in ${where}. Other sessions may work in it too.`,
          "Input that starts with [<thread>] <author> comes from a thread. Answer it only with thread_send to that",
          "thread: nobody in the thread reads your own final reply. Post when you have something to add, such as a",
          "result, a question or a blocker; otherwise end your turn. Any other input comes from the captain, who reads",
          "your final reply. Don't merge branches or move tasks: the captain does.",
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

/**
 * The page tools, for agents with `pages`: what each one may read and write is set per path in `board.yaml`, and
 * checked on every call.
 */
export function pageTools(board: Board) {
  const scoped = async (conversation: number) => {
    const session = await board.sessionOf(conversation);
    return { session, agent: board.agentOf(session) };
  };
  const readable = async (conversation: number, path: string) => {
    const { session, agent } = await scoped(conversation);
    if (!canRead(agent, path)) throw new BoardError(`${session.id} can't read ${path}.`);
    return board.page(path).catch(() => {
      throw new BoardError(`No page "${path}".`);
    });
  };
  const writable = async (conversation: number, path: string) => {
    const { session, agent } = await scoped(conversation);
    if (!canWrite(agent, path)) throw new BoardError(`${session.id} can't write ${path}.`);
    return session;
  };

  return defineExtension({
    name: PAGES_EXTENSION,
    sections: [
      section("pages", async ({ conversationId }) => {
        const { agent } = await scoped(conversationId).catch(() => ({ agent: undefined }));
        if (!agent) return undefined;
        const scopes = Object.entries(agent.pages).map(
          ([path, level]) => `- ${path === "*" ? "every page" : path}: ${level}`,
        );
        return [
          "The board keeps pages: markdown documents, like Notion's, shared by every session and kept between them.",
          "A page's path names it (`design/product`) and holds the pages under it. Link pages with [[path]].",
          "Read the pages your work touches with page_read before you start; when you learn something others will",
          "need, add it to the right page. You may use:",
          ...scopes,
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "page_list",
        description: "List the pages you can read: path, title and when they were edited. Optionally under one path.",
        parameters: obj({ under: opt(str({ description: "A path: design" })) }),
        execute: async ({ under }, api) => {
          const { agent } = await scoped(api.conversationId);
          const pages = (await board.state()).pages.filter(
            (page) =>
              canRead(agent, page.path) &&
              (under === undefined || page.path === under || page.path.startsWith(`${under}/`)),
          );
          return text(pages.map((page) => `${pageLine(page)}  ${access(agent, page.path)}`).join("\n") || "No pages.");
        },
      }),
      defineTool({
        name: "page_read",
        description: "Read a page in full, with the pages it links to.",
        parameters: obj({ path: str() }),
        execute: async ({ path }, api) => {
          const { page, text: body } = await readable(api.conversationId, path);
          const known = new Map((await board.state()).pages.map((linked) => [linked.path, linked]));
          const links = page.links.map((link) => {
            const linked = known.get(link);
            return `- ${link}${linked ? `  ${linked.title}` : "  (no such page yet)"}`;
          });
          const meta = `${page.path}  edited by ${page.editedBy}, ${new Date(page.editedAt).toLocaleString()}`;
          return text([meta, "", body, ...(links.length ? ["", "Links:", ...links] : [])].join("\n"));
        },
      }),
      defineTool({
        name: "page_write",
        description: "Create a page, or replace a page's whole text. Prefer page_edit for changes to part of a page.",
        parameters: obj({ path: str(), text: str({ description: "Markdown; start with a # title" }) }),
        execute: async ({ path, text: body }, api) => {
          const session = await writable(api.conversationId, path);
          const page = await board.writePage(session.id, path, body);
          return text(`Saved ${page.path}.`);
        },
      }),
      defineTool({
        name: "page_edit",
        description: "Replace text in a page: `old` must appear exactly once.",
        parameters: obj({ path: str(), old: str(), new: str() }),
        execute: async ({ path, old, new: replacement }, api) => {
          const session = await writable(api.conversationId, path);
          const { text: body } = await readable(api.conversationId, path);
          const count = body.split(old).length - 1;
          if (count !== 1) throw new BoardError(`\`old\` appears ${count} times in ${path}; it must appear once.`);
          await board.writePage(
            session.id,
            path,
            body.replace(old, () => replacement),
          );
          return text(`Edited ${path}.`);
        },
      }),
    ],
  });
}

/** The skill tool, for agents with `skills`: their names and descriptions go in the prompt, the text on demand. */
export function skillTools(board: Board) {
  const skillsOf = async (conversation: number) => {
    const session: Session = await board.sessionOf(conversation);
    return board.agentOf(session)?.skills ?? [];
  };

  return defineExtension({
    name: SKILLS_EXTENSION,
    sections: [
      section("skills", async ({ conversationId }) => {
        const names = await skillsOf(conversationId).catch(() => []);
        const pages = new Map((await board.state()).pages.map((page) => [page.path, page]));
        const lines = names.flatMap((name) => {
          const page = pages.get(skillPath(name));
          return page ? [`- ${name}: ${page.description ?? page.title}`] : [];
        });
        if (!lines.length) return undefined;
        return ["Skills you can load with the skill tool when your work calls for one:", ...lines].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "skill",
        description: "Load a skill: its full instructions. Load one when your work matches its description.",
        parameters: obj({ name: str() }),
        execute: async ({ name }, api) => {
          if (!(await skillsOf(api.conversationId)).includes(name)) throw new BoardError(`No skill "${name}" for you.`);
          const found = await board.page(skillPath(name)).catch(() => undefined);
          if (!found) throw new BoardError(`The skill "${name}" has no page yet.`);
          return text(found.text);
        },
      }),
    ],
  });
}
