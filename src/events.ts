/** What reaches a session without it asking, shared by the server, which sends it, and the views. */
import { defineEntry } from "@earendil-works/pi-durable";
import type { Sandbox, Task, Thread } from "./contract/index.ts";
import { address } from "./format.ts";

/** The author of what the user's own coding agent does. */
export const MANAGER = "manager";

export type Event = {
  /** A thread message, which the session answers in that thread; anything else is a notice. */
  type: "notice" | "message";
  /** Who did it: a session id, or `manager`. */
  by: string;
  /** What it's about: `t-7`, `api/23`. */
  where: string;
  text: string;
};

/** An event in a session's transcript: the model reads `eventInput`, views show the data. */
export const EventEntry = defineEntry<Event>("board.event");

/** What the model reads. A thread message says how to answer: agents don't, otherwise. */
export function eventInput({ type, by, where, text }: Event): string {
  return type === "message"
    ? `[${where}] ${by}:\n${text}\n\n(Answer in ${where} with thread_send, or end your turn.)`
    : `[${where}] ${by} ${text}`;
}

const taskEvent = (task: Task, text: string): Event => ({ type: "notice", by: MANAGER, where: task.id, text });

/** The task in full, and the thread that has its context, if any. */
export function assigned(task: Task, thread?: string): Event {
  const facts = [
    `status ${task.status}`,
    `labels ${task.labels.join(", ") || "(none)"}`,
    `assignees ${task.assignees.join(", ")}`,
    ...(thread ? [`thread ${thread}`] : []),
  ];
  return taskEvent(
    task,
    [`assigned you: ${task.title}\n${facts.join(" · ")}`, task.description].filter(Boolean).join("\n\n"),
  );
}

/** What changed from `before` to `task`, the new text in full; nothing when nothing did. */
export function changed(before: Task, task: Task): Event | undefined {
  const oldLabels = before.labels.join(", ");
  const labels = task.labels.join(", ");
  const lines = [
    ...(task.title !== before.title ? [`Title: ${task.title}`] : []),
    ...(task.status !== before.status ? [`Status: ${before.status} → ${task.status}`] : []),
    ...(labels !== oldLabels ? [`Labels: ${oldLabels || "(none)"} → ${labels || "(none)"}`] : []),
    ...(task.description !== before.description ? [`Description:\n${task.description}`] : []),
  ];
  return lines.length ? taskEvent(task, `changed the task.\n${lines.join("\n")}`) : undefined;
}

export const unassigned = (task: Task) => taskEvent(task, `took you off: ${task.title}`);

export const deleted = (task: Task) => taskEvent(task, `deleted the task: ${task.title}`);

const threadEvent = (thread: Thread, text: string): Event => ({
  type: "notice",
  by: MANAGER,
  where: address(thread),
  text,
});

export const added = (thread: Thread) =>
  threadEvent(
    thread,
    `added you. Members: ${thread.members.join(", ")}. ${thread.messages} messages: read them with thread_read.`,
  );

export const removed = (thread: Thread) => threadEvent(thread, "removed you. You can no longer read or post there.");

export const threadDeleted = (thread: Thread) => threadEvent(thread, "deleted the thread.");

/** The manager's commits, now in the sandbox, and the files they conflict in, if any. */
export function pushed(sandbox: Sandbox, commits: string[], conflicts: string[]): Event {
  const list = commits.map((commit) => `- ${commit}`).join("\n");
  const conflict = conflicts.length
    ? `\nThey conflict in ${conflicts.join(", ")}: resolve the conflict markers and commit.`
    : "";
  return {
    type: "notice",
    by: MANAGER,
    where: sandbox.id,
    text: `pushed ${commits.length} commits to your branch:\n${list}${conflict}`,
  };
}
