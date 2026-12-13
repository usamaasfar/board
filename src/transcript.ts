/** A room's messages out of its manager's and sessions' entries. Shared by the server and the TUI. */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AssistantEntry, defineEntry } from "@earendil-works/pi-durable";
import type { Message } from "./types.ts";

/** A message as the transcript of the manager or session it reached shows it. */
export const MessageEntry = defineEntry<Message>("board.message");

/**
 * An entry as a room shows it: a message that reached the conversation, or an answer that ended a run, from
 * `answerer` (`manager`, or a session's id), or why it failed. Anything else (tool calls, thinking) isn't one.
 */
export function roomMessage(
  entry: { kind: string; data?: unknown; model?: readonly unknown[] },
  answerer = "manager",
): Message | undefined {
  if (MessageEntry.is(entry as never)) return entry.data as Message;
  const message = entry.model?.[0] as AssistantMessage | undefined;
  if (!AssistantEntry.is(entry as never) || !message) return undefined;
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
export function toolCalls(entry: { kind: string; model?: readonly unknown[] }): { id: string; line: string }[] {
  const message = entry.model?.[0] as AssistantMessage | undefined;
  if (!AssistantEntry.is(entry as never) || !message) return [];
  return message.content.flatMap((part) => {
    if (part.type !== "toolCall") return [];
    const argument = Object.values(part.arguments).find((value) => typeof value === "string");
    const line = argument ? `${part.name}  ${argument.trim().split("\n")[0]}` : part.name;
    return [{ id: part.id, line }];
  });
}
