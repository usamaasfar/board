import * as z from "zod";
import type { Task } from "../board/tasks.ts";
import type { Register } from "./server.ts";

/** `3m ago`, `2h ago`. */
function ago(time: number): string {
  const seconds = Math.max(0, (Date.now() - time) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export const taskLines = (tasks: Pick<Task, "id" | "status" | "title">[]) =>
  tasks.map(({ id, status, title }) => `${id}  ${status}  ${title}`).join("\n") || "No tasks.";

const taskCard = ({ id, status, title, description, createdAt, updatedAt }: Task) =>
  `${id}  ${status}  ${title}\n\n${description || "(no description)"}\n\nCreated ${ago(createdAt)}, updated ${ago(updatedAt)}.`;

const task = z.string().describe("A task's id: t-3.");

/** The coding agent's commitments: only it creates, edits, moves and deletes them. */
export function taskTools(register: Register) {
  register(
    "task_list",
    {
      description: "The Board's tasks, newest first, optionally filtered by status.",
      inputSchema: z.object({ status: z.string().optional() }),
    },
    ({ tasks }, { status }) => taskLines(tasks.list(status)),
  );
  register(
    "task_search",
    {
      description: "Tasks whose id, title or description contain every word of the query.",
      inputSchema: z.object({ query: z.string() }),
    },
    ({ tasks }, { query }) => taskLines(tasks.search(query)),
  );
  register(
    "task_read",
    { description: "A task in full.", inputSchema: z.object({ task }) },
    ({ tasks }, { task: id }) => taskCard(tasks.read(id)),
  );
  register(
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
    ({ tasks }, { title, description, status }) =>
      taskCard(tasks.create(title, status ?? tasks.firstStatus(), description)),
  );
  register(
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
    ({ tasks }, { task: id, ...change }) => taskCard(tasks.update(id, change)),
  );
  register(
    "task_delete",
    { description: "Delete a task.", inputSchema: z.object({ task }) },
    ({ tasks }, { task: id }) => `Deleted ${tasks.delete(id).id}.`,
  );
}
