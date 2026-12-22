import * as z from "zod";
import type { Register } from "./server.ts";

const path = z.string().describe("A page's path: design/product.");

export const pageLines = (pages: { path: string; title: string }[]) =>
  pages.map(({ path, title }) => `${path}  ${title}`).join("\n") || "No pages.";

export function pageList({ pages }: { pages: { list(): { path: string; title: string }[] } }) {
  return pageLines(pages.list());
}

export function pageSearch(
  { pages }: { pages: { search(query: string): { path: string; title: string }[] } },
  { query }: { query: string },
) {
  return pageLines(pages.search(query));
}

export function pageRead(
  { pages }: { pages: { read(path: string): { content: string; token: string } } },
  { path }: { path: string },
) {
  const { content, token } = pages.read(path);
  return `token: ${token}\n\n${content}`;
}

export function pageWrite(
  { pages }: { pages: { write(path: string, content: string, token?: string): { token: string } } },
  { path, content, token }: { path: string; content: string; token?: string },
) {
  return `Wrote ${path}. Its token: ${pages.write(path, content, token).token}`;
}

export function pageDelete({ pages }: { pages: { delete(path: string): void } }, { path }: { path: string }) {
  pages.delete(path);
  return `Deleted ${path}.`;
}

/** Shared knowledge: everyone reads it, and only the coding agent writes it. */
export function pageTools(register: Register) {
  register("page_list", { description: "Every page: its path and title.", inputSchema: z.object({}) }, pageList);
  register(
    "page_search",
    {
      description: "The pages whose path or text contain every word of the query.",
      inputSchema: z.object({ query: z.string() }),
    },
    pageSearch,
  );
  register(
    "page_read",
    {
      description: "A page's text, and the token to pass to page_write to replace it.",
      inputSchema: z.object({ path }),
    },
    pageRead,
  );
  register(
    "page_write",
    {
      description:
        "Create or replace a page of Markdown. Pass the token page_read gave you to be refused if the page changed since.",
      inputSchema: z.object({ path, content: z.string(), token: z.string().optional() }),
    },
    pageWrite,
  );
  register("page_delete", { description: "Delete a page.", inputSchema: z.object({ path }) }, pageDelete);
}
