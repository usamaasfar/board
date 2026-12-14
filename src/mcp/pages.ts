import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { pageLevel, pageMatches, pageText } from "../board/format.ts";
import type { Answer } from "./server.ts";

/** The Board's shared knowledge: the coding agent reads, writes and deletes any page. */
export function pageTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "page_list",
    {
      description: "The pages one level under a path (the top by default), with how many are below each.",
      inputSchema: z.object({ path: z.string().optional() }),
    },
    ({ path }) => answer(async ({ pages }) => pageLevel(await pages.list(), path)),
  );
  server.registerTool(
    "page_read",
    {
      description: "A page's current text.",
      inputSchema: z.strictObject({ path: z.string() }),
    },
    ({ path }) => answer(async ({ pages }) => pageText(path, await pages.read(path))),
  );
  server.registerTool(
    "page_write",
    {
      description:
        "Create a page or replace its text. Pass the edit token you read to write only if nobody changed it since.",
      inputSchema: z.strictObject({ path: z.string(), content: z.string(), token: z.string().optional() }),
    },
    ({ path, content, token }) =>
      answer(async ({ pages }) => {
        const page = await pages.write("coding agent", path, content, token);
        return `Saved ${page.path}, edit token ${page.token}.`;
      }),
  );
  server.registerTool(
    "page_delete",
    {
      description: "Delete a page: it leaves listings and search.",
      inputSchema: z.object({ path: z.string() }),
    },
    ({ path }) =>
      answer(async ({ pages }) => {
        await pages.delete(path);
        return `Deleted ${path}.`;
      }),
  );
  server.registerTool(
    "page_search",
    {
      description: "Pages where every word of the query is in the path, title or text.",
      inputSchema: z.object({ query: z.string().min(1) }),
    },
    ({ query }) => answer(async ({ pages }) => pageMatches(await pages.search(query))),
  );
}
