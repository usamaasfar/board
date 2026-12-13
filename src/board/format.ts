/** Text replies agents read, shared by the tools of managers and agents and the MCP tools of the coding agent. */
import { pagesUnder } from "../pages.ts";
import type { PageView, Task } from "../types.ts";
import type { PageChange } from "./pages.ts";

/** A task in full: `t-3  [todo]  Title`, then its description. */
export function taskCard(task: Task): string {
  return [`${task.id}  [${task.status}]  ${task.title}`, ...(task.description ? ["", task.description] : [])].join(
    "\n",
  );
}

/** The pages one level under `path` (the top by default), with how many are below each. */
export function pageLevel(pages: PageView[], path?: string): string {
  const lines = pagesUnder(pages, path || undefined).map(
    (node) => `${node.path}${node.page ? `  ${node.title}` : ""}${node.below ? `  (${node.below} below)` : ""}`,
  );
  return lines.join("\n") || (path ? `Nothing under ${path}.` : "No pages yet.");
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
