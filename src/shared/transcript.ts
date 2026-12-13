/**
 * Messages out of managers' and sessions' entries, as the runtime and the TUI both read them. Inputs Board submits are
 * `board.message` entries: who sent it and when, beside the model's user message, which holds the text and images
 * once. Answers are the model's own assistant entries.
 */
import { defineEntry, type EntryRecord } from "@earendil-works/pi-durable";

/** Who sent an input, and when: `coding agent`, `board`, `manager`, or a session (`#2 engineer`). */
export const MessageEntry = defineEntry<{ from: string; at: number }>("board.message");

/** A message as a room or session shows it. */
export type Message = { from: string; text: string; at: number };

/**
 * An entry as a message: an input Board submitted, or an answer that ended a run, from `answerer` (`manager`, or a
 * session), or why it failed. Anything else (tool calls, thinking) isn't one.
 */
export function messageOf(entry: EntryRecord, answerer = "manager"): Message | undefined {
  const message = entry.model?.[0];
  if (MessageEntry.is(entry) && message?.role === "user") {
    const { from, at } = entry.data;
    const parts =
      typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    const text = parts
      .flatMap((part) => (part.type === "text" && !part.text.startsWith("[image ") ? [part.text] : []))
      .join("\n")
      .replace(`[${from}]\n`, "")
      .trim();
    return { from, at, text };
  }
  if (message?.role !== "assistant") return undefined;
  // When it was written: `timestamp` is when its request started.
  const at = message.timestamp + (message.durationMs ?? 0);
  if (message.stopReason === "error" || message.stopReason === "aborted")
    return { from: answerer, text: `(${message.errorMessage ?? message.stopReason})`, at };
  if (message.stopReason !== "stop") return undefined;
  const text = message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
  return text ? { from: answerer, text, at } : undefined;
}

/** The tool calls an answer makes, each as a line: the tool, then its first text argument (`bash  bun test`). */
export function toolCalls(entry: EntryRecord): { id: string; line: string }[] {
  const message = entry.model?.[0];
  if (message?.role !== "assistant") return [];
  return message.content.flatMap((part) => {
    if (part.type !== "toolCall") return [];
    const argument = Object.values(part.arguments).find((value) => typeof value === "string");
    return [{ id: part.id, line: argument ? `${part.name}  ${argument.trim().split("\n")[0]}` : part.name }];
  });
}
