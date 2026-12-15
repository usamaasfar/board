import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import type { PageView } from "../../shared/pages.ts";
import type { Pages } from "../pages.ts";
import type { Task, Tasks } from "../tasks.ts";

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

const taskLines = (tasks: Task[]) =>
  tasks.map(({ id, status, title }) => `${id}  ${status}  ${title}`).join("\n") || "No tasks.";

const pageLines = (pages: PageView[]) => pages.map(({ path, title }) => `${path}  ${title}`).join("\n") || "No pages.";

/** What every manager and worker can read of the Board's tasks and pages. Writing them is the coding agent's. */
export function createWorkspaceExtension(tasks: Tasks, pages: Pages) {
  return defineExtension({
    name: "board-workspace",
    tools: [
      defineTool({
        name: "task_list",
        description: "The coding agent's tasks, newest first, optionally filtered by status.",
        parameters: obj({ status: opt(str()) }),
        execute: async ({ status }) => text(taskLines(tasks.list(status))),
      }),
      defineTool({
        name: "task_search",
        description: "Tasks whose id, title or description contain every word of the query.",
        parameters: obj({ query: str() }),
        execute: async ({ query }) => text(taskLines(tasks.search(query))),
      }),
      defineTool({
        name: "task_read",
        description: "One task in full, by id: `t-3`.",
        parameters: obj({ id: str() }),
        execute: async ({ id }) => {
          const task = tasks.read(id);
          return text(`${task.id}  ${task.status}  ${task.title}\n\n${task.description}`.trimEnd());
        },
      }),
      defineTool({
        name: "page_list",
        description: "Every page: its path and title.",
        parameters: obj({}),
        execute: async () => text(pageLines(pages.list())),
      }),
      defineTool({
        name: "page_search",
        description: "The pages whose path or text contain every word of the query.",
        parameters: obj({ query: str() }),
        execute: async ({ query }) => text(pageLines(pages.search(query))),
      }),
      defineTool({
        name: "page_read",
        description: "A page's text, by path.",
        parameters: obj({ path: str() }),
        execute: async ({ path }) => text(pages.read(path).content),
      }),
    ],
  });
}
