import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Answer } from "./server.ts";

const path = z.string().describe("A page's path: design/product.");

const lines = (pages: { path: string; title: string }[]) =>
  pages.map(({ path, title }) => `${path}  ${title}`).join("\n") || "No pages.";

/** Shared knowledge: everyone reads it, and only the coding agent writes it. */
export function pageTools(server: McpServer, answer: Answer) {
  server.registerTool("page_list", { description: "Every page: its path and title.", inputSchema: z.object({}) }, () =>
    answer(({ pages }) => lines(pages.list())),
  );
  server.registerTool(
    "page_search",
    {
      description: "The pages whose path or text contain every word of the query.",
      inputSchema: z.object({ query: z.string() }),
    },
    ({ query }) => answer(({ pages }) => lines(pages.search(query))),
  );
  server.registerTool(
    "page_read",
    {
      description: "A page's text, and the token to pass to page_write to replace it.",
      inputSchema: z.object({ path }),
    },
    ({ path: at }) =>
      answer(({ pages }) => {
        const { content, token } = pages.read(at);
        return `token: ${token}\n\n${content}`;
      }),
  );
  server.registerTool(
    "page_write",
    {
      description:
        "Create or replace a page of Markdown. Pass the token page_read gave you to be refused if the page changed since.",
      inputSchema: z.object({ path, content: z.string(), token: z.string().optional() }),
    },
    ({ path: at, content, token }) =>
      answer(({ pages }) => `Wrote ${at}. Its token: ${pages.write(at, content, token).token}`),
  );
  server.registerTool(
    "page_delete",
    { description: "Delete a page.", inputSchema: z.object({ path }) },
    ({ path: at }) =>
      answer(({ pages }) => {
        pages.delete(at);
        return `Deleted ${at}.`;
      }),
  );
}
