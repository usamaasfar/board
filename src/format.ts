/** Plain-text forms of board objects, for the agents' board tools. */
import type { Page, Task } from "./contract/index.ts";
import type { PageNode } from "./pages.ts";

export function taskLine(task: Task): string {
  const labels = task.labels.length ? `  {${task.labels.join(", ")}}` : "";
  const assignees = task.assignees.length ? `  → ${task.assignees.join(", ")}` : "";
  return `${task.id}  [${task.status}]${labels}  ${task.title}${assignees}`;
}

/** A task in full. */
export function taskCard(task: Task): string {
  const lines = [
    `${task.id}  ${task.title}`,
    `status     ${task.status}`,
    `labels     ${task.labels.join(", ") || "(none)"}`,
    `assignees  ${task.assignees.join(", ") || "nobody"}`,
  ];
  return [...lines, ...(task.description ? ["", task.description] : [])].join("\n");
}

/** A page in a list of one level: `design  Design  3 under`. */
export function nodeLine(node: PageNode): string {
  return [node.path, node.page ? node.title : "", node.below ? `${node.below} under` : ""].filter(Boolean).join("  ");
}

export function pageLine(page: Page): string {
  return `${page.path}  ${page.title}  ${new Date(page.editedAt).toLocaleString()}`;
}

/** Whether every word of `query` is in `text`, in any case and order: the board's search. */
export function matches(text: string, query: string): boolean {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}
