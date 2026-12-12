import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { MANAGER } from "../../config.ts";
import { nodeLine, pageLine } from "../../format.ts";
import { canWrite, pagesUnder } from "../../pages.ts";
import type { Board } from "../board.ts";
import { BoardError } from "../errors.ts";
import { text } from "./output.ts";

/**
 * The board's pages, for every session: it reads them all, and writes where its agent's `pages` say, checked on every
 * call against `board.yaml` as loaded now, so `board reload` changes it for running sessions too. Managers write
 * everywhere, and delete.
 */
export function pageTools(board: Board) {
  const writer = async (conversation: number, path: string) => {
    const session = await board.sessionOf(conversation);
    if (session.agent !== MANAGER && !canWrite(board.agentOf(session), path))
      throw new BoardError(`You can't write ${path}.`);
    return session.id;
  };

  return defineExtension({
    name: "board-pages",
    sections: [
      section("pages", async ({ conversationId }) => {
        const session = await board.sessionOf(conversationId).catch(() => undefined);
        if (!session) return undefined;
        const scopes =
          session.agent === MANAGER
            ? ["every page"]
            : Object.keys(board.agentOf(session)?.pages ?? {}).map((path) => (path === "*" ? "every page" : path));
        return [
          "Pages are the board's docs: markdown, by path (design/product), shared by every session and kept between",
          "them. Read the ones your work touches with page_read before you start; [[path]] in a page links to another.",
          scopes.length
            ? `When you learn something others will need, add it to the right page. You may write: ${scopes.join(", ")}.`
            : "You may not write pages.",
        ].join("\n");
      }),
    ],
    tools: [
      defineTool({
        name: "page_list",
        description:
          "List pages one level at a time: the top ones, or the ones under `under`, with how many are under each. With `query`, every page where each word appears.",
        parameters: obj({ under: opt(str({ description: "A path: design" })), query: opt(str()) }),
        execute: async ({ under, query }) => {
          const lines =
            query === undefined
              ? pagesUnder((await board.state()).pages, under).map(nodeLine)
              : (await board.searchPages(query, under)).map(pageLine);
          return text(lines.join("\n") || "No pages.");
        },
      }),
      defineTool({
        name: "page_read",
        description: "Read a page in full.",
        parameters: obj({ path: str() }),
        execute: async ({ path }) => {
          const { page, text: body } = await board.page(path);
          return text(
            `${page.path}  edited by ${page.editedBy}, ${new Date(page.editedAt).toLocaleString()}\n\n${body}`,
          );
        },
      }),
      defineTool({
        name: "page_write",
        description: "Create a page, or replace its whole text. Prefer page_edit to change part of a page.",
        parameters: obj({ path: str(), text: str({ description: "Markdown; start with a # title" }) }),
        execute: async ({ path, text: body }, api) => {
          const page = await board.writePage(await writer(api.conversationId, path), path, body);
          return text(`Saved ${page.path}.`);
        },
      }),
      defineTool({
        name: "page_edit",
        description:
          "Replace text in a page: each `old` must appear exactly once, edits mustn't overlap, and all of them are saved as one version.",
        parameters: obj({ path: str(), edits: arr(obj({ old: str(), new: str() })) }),
        execute: async ({ path, edits }, api) => {
          await board.editPage(await writer(api.conversationId, path), path, edits);
          return text(`Edited ${path}.`);
        },
      }),
      defineTool({
        name: "page_delete",
        description: "Delete a page; the pages under it stay. Only managers can.",
        parameters: obj({ path: str() }),
        execute: async ({ path }, api) => {
          if ((await board.sessionOf(api.conversationId)).agent !== MANAGER)
            throw new BoardError("Only managers delete pages.");
          await board.deletePage(path);
          return text(`Deleted ${path}.`);
        },
      }),
    ],
  });
}
