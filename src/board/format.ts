/** Text agents read, the same from the tools of managers and workers and from the coding agent's MCP tools. */
import { type PageVersion, type PageView, pagesUnder } from "../shared/pages.ts";
import type { Task } from "../shared/tasks.ts";
import type { PageChange } from "./pages.ts";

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

/** A version of a page: which, whether it's the latest, who wrote it and when, then its text. */
export function pageText(path: string, page: PageVersion & { latest: number }): string {
  const latest = page.version === page.latest ? "latest" : `latest is ${page.latest}`;
  return `${path}  version ${page.version} (${latest}), by ${page.by}, ${ago(page.at)}\n\n${page.text}`;
}

/** Pages a search found, a line each. */
export function pageMatches(pages: PageView[]): string {
  return pages.map((page) => `${page.path}  ${page.title}`).join("\n") || "No page matches.";
}

/** A page's versions, newest first: `v12  2h ago  coding agent  1.2 KB`, or `deleted`. */
export function pageHistory(path: string, changes: PageChange[]): string {
  const lines = changes.map(
    (change) =>
      `v${change.version}  ${ago(change.at)}  ${change.by}  ${change.deleted ? "deleted" : size(change.size ?? 0)}`,
  );
  return [`${path}, newest first:`, ...lines].join("\n");
}

/** How long ago, compactly: `now`, `5m ago`, `3h ago`, `2d ago`. */
export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

const size = (chars: number) => (chars < 1024 ? `${chars} B` : `${(chars / 1024).toFixed(1)} KB`);
