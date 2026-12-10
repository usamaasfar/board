/** Plain-text forms of board objects, shared by the CLI and the agents' board tools. */
import type { Message, Page, Task, Thread } from "./contract/index.ts";

export function taskLine(task: Task): string {
  const assignees = task.assignees.length ? `  → ${task.assignees.join(", ")}` : "";
  return `${task.id}  [${task.status}]  ${task.title}${assignees}`;
}

/** A task in full. */
export function taskCard(task: Task): string {
  const lines = [
    `${task.id}  ${task.title}`,
    `status     ${task.status}`,
    `assignees  ${task.assignees.join(", ") || "nobody"}`,
  ];
  return [...lines, ...(task.description ? ["", task.description] : [])].join("\n");
}

/** `api/23`. */
export function address(thread: Thread): string {
  return `${thread.channel}/${thread.id}`;
}

export function threadLine(thread: Thread): string {
  return `${address(thread)}  ${thread.messages} msg  ${thread.preview}`;
}

export function pageLine(page: Page): string {
  return `${page.path}  ${page.title}  ${new Date(page.editedAt).toLocaleString()}`;
}

export function messageText(message: Message): string {
  return `${message.author}  ${new Date(message.at).toLocaleString()}\n${message.text}`;
}
