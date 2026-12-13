import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { pageHistory, pageLevel, pageMatches, pageText } from "../board/format.ts";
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
      description: "A page's latest version, or an earlier one from page_history.",
      inputSchema: z.object({ path: z.string(), version: z.number().int().positive().optional() }),
    },
    ({ path, version }) => answer(async ({ pages }) => pageText(path, await pages.read(path, version))),
  );
  server.registerTool(
    "page_write",
    {
      description:
        "Create a page or replace its text. Pass the version you read to write only if nobody changed it since.",
      inputSchema: z.object({ path: z.string(), content: z.string(), version: z.number().int().positive().optional() }),
    },
    ({ path, content, version }) =>
      answer(async ({ pages }) => {
        const page = await pages.write("coding agent", path, content, version);
        return `Saved ${page.path}, version ${page.version}.`;
      }),
  );
  server.registerTool(
    "page_delete",
    {
      description:
        "Delete a page: it leaves listings and search, its history stays, and writing its path again continues it.",
      inputSchema: z.object({ path: z.string() }),
    },
    ({ path }) => answer(async ({ pages }) => `Deleted ${(await pages.delete("coding agent", path)).path}.`),
  );
  server.registerTool(
    "page_history",
    {
      description: "A page's versions, newest first: who wrote each and when.",
      inputSchema: z.object({ path: z.string() }),
    },
    ({ path }) => answer(async ({ pages }) => pageHistory(path, await pages.history(path))),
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
