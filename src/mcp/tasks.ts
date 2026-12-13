import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ago, taskCard, taskLines } from "../board/format.ts";
import type { Answer } from "./server.ts";

const TaskId = z.string().describe("t-3");

/** The coding agent's commitments: only it creates, edits, moves and deletes them. */
export function taskTools(server: McpServer, answer: Answer) {
  server.registerTool(
    "task_list",
    {
      description: "The Board's tasks, or those in one status.",
      inputSchema: z.object({ status: z.string().optional() }),
    },
    ({ status }) =>
      answer(async ({ tasks }) => {
        const statuses = tasks.statuses().map((s) => s.name);
        return `${taskLines(await tasks.list(status))}\nStatuses: ${statuses.join(", ")}.`;
      }),
  );
  server.registerTool(
    "task_read",
    { description: "A task in full.", inputSchema: z.object({ task: TaskId }) },
    ({ task }) =>
      answer(async ({ tasks }) => {
        const found = await tasks.read(task);
        return `${taskCard(found)}\n\nCreated ${ago(found.createdAt)}, updated ${ago(found.updatedAt)}.`;
      }),
  );
  server.registerTool(
    "task_create",
    {
      description: "Track a commitment. It starts in the first status; mention its id to the rooms that work on it.",
      inputSchema: z.object({ title: z.string().min(1), description: z.string().optional() }),
    },
    ({ title, description }) => answer(async ({ tasks }) => taskCard(await tasks.create(title, description))),
  );
  server.registerTool(
    "task_update",
    {
      description: "Change a task's title, description or status.",
      inputSchema: z.object({
        task: TaskId,
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        status: z.string().optional(),
      }),
    },
    ({ task, ...change }) => answer(async ({ tasks }) => taskCard(await tasks.update(task, change))),
  );
  server.registerTool(
    "task_delete",
    { description: "Delete a task.", inputSchema: z.object({ task: TaskId }) },
    ({ task }) => answer(async ({ tasks }) => `Deleted ${(await tasks.delete(task)).id}.`),
  );
}
