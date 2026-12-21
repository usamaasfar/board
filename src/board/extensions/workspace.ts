import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import type { Worker } from "../../config/schema.ts";
import type { PageView } from "../../shared/pages.ts";
import type { Pages } from "../pages.ts";
import type { Task, Tasks } from "../tasks.ts";

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

const taskLines = (tasks: Task[]) =>
  tasks.map(({ id, status, title }) => `${id}  ${status}  ${title}`).join("\n") || "No tasks.";

const pageLines = (pages: PageView[]) => pages.map(({ path, title }) => `${path}  ${title}`).join("\n") || "No pages.";

/** Page tools are installed on role extensions, never on the shared default. */
export function pageTools(pages: Pages, current: () => Worker | undefined) {
  const scoped = pages.forRole(current);
  return [
    defineTool({
      name: "page_list",
      description: "Accessible pages: their paths and titles.",
      parameters: obj({}),
      execute: async () => text(pageLines(scoped.list())),
    }),
    defineTool({
      name: "page_search",
      description: "Accessible pages whose path or text contain every word of the query.",
      parameters: obj({ query: str() }),
      execute: async ({ query }) => text(pageLines(scoped.search(query))),
    }),
    defineTool({
      name: "page_read",
      description: "Read an accessible page, with its edit token when writable.",
      parameters: obj({ path: str() }),
      execute: async ({ path }) => {
        const page = scoped.read(path);
        return text(scoped.canWrite(path) ? `token: ${page.token}\n\n${page.content}` : page.content);
      },
    }),
    defineTool({
      name: "page_write",
      description: "Create or replace a writable page, optionally checking its edit token.",
      parameters: obj({ path: str(), content: str(), token: opt(str()) }),
      execute: async ({ path, content, token }) => {
        const page = scoped.write(path, content, token);
        return text(`Wrote ${page.path}. Edit token: ${page.token}`);
      },
    }),
  ];
}

/** Tasks are available to every manager and worker, including removed roles. */
export function createWorkspaceExtension(tasks: Tasks) {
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
    ],
  });
}
