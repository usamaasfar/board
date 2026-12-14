/** Text agents read, the same from the tools of managers and workers and from the coding agent's MCP tools. */
import { type PageContent, type PageView, pagesUnder } from "../shared/pages.ts";
import type { Task } from "../shared/tasks.ts";

/** A task on one line: `t-3  [todo]  Title`. */
export const taskLine = (task: Task) => `${task.id}  [${task.status}]  ${task.title}`;

/** A task in full: its line, then its description. */
export function taskCard(task: Task): string {
  return task.description ? `${taskLine(task)}\n\n${task.description}` : taskLine(task);
}

/** Tasks, a line each. */
export function taskLines(tasks: readonly Task[]): string {
  return tasks.map(taskLine).join("\n") || "No tasks.";
}

/** The pages one level under `path` (the top by default), with how many are below each. */
export function pageLevel(pages: PageView[], path?: string): string {
  const lines = pagesUnder(pages, path || undefined).map(
    (node) => `${node.path}${node.page ? `  ${node.title}` : ""}${node.below ? `  (${node.below} below)` : ""}`,
  );
  return lines.join("\n") || (path ? `Nothing under ${path}.` : "No pages yet.");
}

/** The current page and its opaque concurrency token. */
export function pageText(path: string, page: PageContent & { token: string }): string {
  return `${path}  edit token ${page.token}, by ${page.by}, ${ago(page.at)}\n\n${page.text}`;
}

/** Pages a search found, a line each. */
export function pageMatches(pages: PageView[]): string {
  return pages.map((page) => `${page.path}  ${page.title}`).join("\n") || "No page matches.";
}

/** How long ago, compactly: `now`, `5m ago`, `3h ago`, `2d ago`. */
export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
