import { defineExtension, defineTool, GenerationTask, hook, section } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { pagesUnder } from "../../pages.ts";
import type { Workspace } from "../workspace.ts";
import { text } from "./text.ts";

/**
 * What every manager and session runs with: who it is, its instructions from pages (read again on every request, so an
 * edit reaches everyone at once), and reading pages. After each run, its room's sandbox is worked out again: the run may
 * have changed the room's work.
 */
export function agentExtension(workspace: () => Workspace) {
  return defineExtension({
    name: "board",
    sections: [
      section("board", async ({ conversationId }) => {
        const found = await workspace().whoIs(conversationId);
        if (!found) return undefined;
        const { room, session } = found;
        const where = `You work in room #${room.id} of the workspace "${workspace().config.name}": ${room.title}`;
        const sandbox = `Its sandbox is a Linux VM with the repo cloned at your working directory, on branch board/room-${room.id}. Everyone in the room works there.`;
        if (!session) return [where, sandbox].join("\n");
        return [
          `You are ${session.id}, a session of the agent "${session.agent}". ${where}`,
          sandbox,
          "Work reaches you from the room's manager. Your final answer goes back to it: say what you did, what you ran",
          "and its results, what you didn't check, and what you decided alone. Ask it there when you're blocked.",
        ].join("\n");
      }),
      section(
        "instructions-pages",
        async ({ conversationId }) => {
          const ws = workspace();
          const found = await ws.whoIs(conversationId);
          const instructions = found && ws.agentOf(found.session)?.instructions;
          if (!Array.isArray(instructions)) return undefined;
          const pages = await Promise.all(instructions.map((path) => ws.page(path).catch(() => undefined)));
          return (
            pages
              .map((found) => found?.text.trim())
              .filter(Boolean)
              .join("\n\n") || undefined
          );
        },
        { tag: false },
      ),
      section("pages", () =>
        [
          "Pages are the workspace's shared docs: markdown by path (design/product), kept across rooms and sessions.",
          "Read the ones your work touches with page_read before you start; [[path]] in a page links to another.",
        ].join("\n"),
      ),
    ],
    tools: [
      defineTool({
        name: "page_list",
        description:
          "List pages one level at a time: the top ones, or those under `under`, with how many are below each. With `query`, every page where each word appears.",
        parameters: obj({ under: opt(str({ description: "A path: design" })), query: opt(str()) }),
        execute: async ({ under, query }) => {
          const ws = workspace();
          const lines =
            query === undefined
              ? pagesUnder((await ws.state()).pages, under).map(
                  (node) =>
                    `${node.path}${node.page ? `  ${node.title}` : ""}${node.below ? `  (${node.below} below)` : ""}`,
                )
              : (await ws.searchPages(query, under)).map((page) => `${page.path}  ${page.title}`);
          return text(lines.join("\n") || "No pages.");
        },
      }),
      defineTool({
        name: "page_read",
        description: "Read a page in full.",
        parameters: obj({ path: str() }),
        execute: async ({ path }) => {
          const { page, text: body } = await workspace().page(path);
          return text(
            `${page.path}  edited by ${page.editedBy}, ${new Date(page.editedAt).toLocaleString()}\n\n${body}`,
          );
        },
      }),
    ],
    hooks: [
      hook(GenerationTask, {
        afterRun: async (_run, { conversationId }) => {
          const found = await workspace().whoIs(conversationId);
          if (found) void workspace().sandboxes.refresh(found.room);
          return undefined;
        },
      }),
    ],
  });
}
