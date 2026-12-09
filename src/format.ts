/** Plain-text forms of board objects, shared by the CLI and the agents' board tools. */
import type { Message, Page, Session, Task, Thread } from "./contract/index.ts";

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

/** The input that gives `sessions` a task. */
export function assignment(task: Task, sessions: Session[]): string {
  const to = sessions.map((session) => session.id).join(", ");
  return [`${task.id} is assigned to ${to}: ${task.title}`, task.description].filter(Boolean).join("\n\n");
}

/** The input a thread message becomes for its subscribers; it says how to answer, or agents don't. */
export function threadInput(where: string, author: string, text: string): string {
  return `[${where}] ${author}:\n${text}\n\n(Answer in ${where} with thread_send, or end your turn.)`;
}

/** Who sent an input and where from, read back from `threadInput` and `assignment`; the manager otherwise. */
export function inputOrigin(input: string): { author: string; where?: string; text: string } {
  const message = input.match(/^\[([^\]]+)\] ([^:\n]+):\n([\s\S]*)\n\n\(Answer in [^\n]+\)$/);
  if (message) return { author: message[2] ?? "", where: message[1], text: message[3] ?? "" };
  const assigned = input.match(/^(t-\d+) is assigned to /);
  return { author: "manager", where: assigned?.[1], text: input };
}
