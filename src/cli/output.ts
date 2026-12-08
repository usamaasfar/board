import type { Task } from "../contract/index.ts";

/** The `--json` flag of commands that print something. */
export const json = { json: { type: "boolean", description: "Print JSON" } } as const;

export function print(value: unknown, text: string, asJson = false): void {
  console.log(asJson ? JSON.stringify(value, null, 2) : text);
}

export function taskLine(task: Task): string {
  return `${task.id}  [${task.status}]  ${task.title}${task.assignee ? `  → ${task.assignee}` : ""}`;
}

/** A task in full. */
export function taskCard(task: Task): string {
  const lines = [`${task.id}  ${task.title}`, `status    ${task.status}`, `assignee  ${task.assignee ?? "nobody"}`];
  return [...lines, ...(task.description ? ["", task.description] : [])].join("\n");
}
