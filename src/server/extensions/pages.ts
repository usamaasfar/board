import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { pageLine } from "../../format.ts";
import { access, canRead, canWrite, PAGES_EXTENSION } from "../../pages.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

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
          await readable(api.conversationId, path);
          await board.writePage(session.id, path, (body) => {
            const count = body.split(old).length - 1;
            if (count !== 1) throw new BoardError(`\`old\` appears ${count} times in ${path}; it must appear once.`);
            return body.replace(old, () => replacement);
          });
          return text(`Edited ${path}.`);
        },
      }),
    ],
  });
}
