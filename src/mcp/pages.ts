import * as z from "zod";
import type { Register } from "./server.ts";

const path = z.string().describe("A page's path: design/product.");

export const pageLines = (pages: { path: string; title: string }[]) =>
  pages.map(({ path, title }) => `${path}  ${title}`).join("\n") || "No pages.";

/** Shared knowledge: everyone reads it, and only the coding agent writes it. */
export function pageTools(register: Register) {
  register("page_list", { description: "Every page: its path and title.", inputSchema: z.object({}) }, ({ pages }) =>
    pageLines(pages.list()),
  );
  register(
    "page_search",
    {
      description: "The pages whose path or text contain every word of the query.",
      inputSchema: z.object({ query: z.string() }),
    },
    ({ pages }, { query }) => pageLines(pages.search(query)),
  );
  register(
    "page_read",
    {
      description: "A page's text, and the token to pass to page_write to replace it.",
      inputSchema: z.object({ path }),
    },
    ({ pages }, { path: at }) => {
      const { content, token } = pages.read(at);
      return `token: ${token}\n\n${content}`;
    },
  );
  register(
    "page_write",
    {
      description:
        "Create or replace a page of Markdown. Pass the token page_read gave you to be refused if the page changed since.",
      inputSchema: z.object({ path, content: z.string(), token: z.string().optional() }),
    },
    ({ pages }, { path: at, content, token }) => `Wrote ${at}. Its token: ${pages.write(at, content, token).token}`,
  );
  register(
    "page_delete",
    { description: "Delete a page.", inputSchema: z.object({ path }) },
    ({ pages }, { path: at }) => {
      pages.delete(at);
      return `Deleted ${at}.`;
    },
  );
}
