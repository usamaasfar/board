import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { taskCard, taskLines } from "./format.ts";
import type { Answer } from "./server.ts";

const task = z.string().describe("A task's id: t-3.");

/** The coding agent's commitments: only it creates, edits, moves and deletes them. */
export function taskTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "task_list",
    {
      description: "The Board's tasks, newest first, optionally filtered by status.",
      inputSchema: z.object({ status: z.string().optional() }),
    },
    ({ status }) => answer(({ tasks }) => taskLines(tasks.list(status))),
  );
  server.registerTool(
    "task_search",
    {
      description: "Tasks whose id, title or description contain every word of the query.",
      inputSchema: z.object({ query: z.string() }),
    },
    ({ query }) => answer(({ tasks }) => taskLines(tasks.search(query))),
  );
  server.registerTool(
    "task_read",
    { description: "A task in full.", inputSchema: z.object({ task }) },
    ({ task: id }) => answer(({ tasks }) => taskCard(tasks.read(id))),
  );
  server.registerTool(
    "task_create",
    {
      description:
        "Track a commitment, in the first status or the one you name. Mention its id to the rooms that work on it.",
      inputSchema: z.object({
        title: z.string().min(1),
        description: z.string().optional(),
        status: z.string().optional(),
      }),
    },
    ({ title, description, status }) =>
      answer(({ tasks }) => taskCard(tasks.create(title, status ?? tasks.firstStatus(), description))),
  );
  server.registerTool(
    "task_update",
    {
      description: "Change a task's title, description or status.",
      inputSchema: z.object({
        task,
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        status: z.string().optional(),
      }),
    },
    ({ task: id, ...change }) => answer(({ tasks }) => taskCard(tasks.update(id, change))),
  );
  server.registerTool(
    "task_delete",
    { description: "Delete a task.", inputSchema: z.object({ task }) },
    ({ task: id }) => answer(({ tasks }) => `Deleted ${tasks.delete(id).id}.`),
  );
}
