/**
 * Messages out of managers' and sessions' entries, as the runtime and the TUI both read them. Inputs Board submits are
 * `board.message` entries; passive notes are `board.notice`. The model's user message holds the text, images and
 * timestamp. Answers are the model's own assistant entries.
 */
import { type ConversationView, defineEntry, type EntryRecord, type InboxState } from "@earendil-works/pi-durable";

/** Who sent an active input: `coding agent`, `board`, `manager`, or a session (`#2 engineer`). */
export const MessageEntry = defineEntry<{ from: string }>("board.message");

/** A passive note from Board, not a new input to answer. */
const NoticeEntry = defineEntry<never>("board.notice");

/** A notice's time is when it was created, not when Pi appended it at a conversation boundary. */
export type Message = { from: string; text: string; at: number; notice?: true };

/** An input queued for a manager or worker: its sender, text, mode, and whether it still waits for the sandbox. */
export type QueuedInput = {
  from: string;
  text: string;
  mode: "steer" | "followUp";
  waiting?: "sandbox";
};

/** A conversation as the terminal follows it: Pi Durable's live window, the messages before it, and its queue now. */
export type Transcript = { view: ConversationView; earlier: Message[]; queued: QueuedInput[] };

type InputPart = { readonly type: string; readonly text?: string };

/**
 * Plain text of an input's content: its text parts, without the `[from]` line `input()` adds or `[image ...]`
 * placeholders.
 */
function inputText(content: string | readonly InputPart[], from: string): string {
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : content;
  return parts
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" && !part.text.startsWith("[image ") ? [part.text] : [],
    )
    .join("\n")
    .replace(`[${from}]\n`, "")
    .trim();
}

/**
 * The inputs queued now, in their sources' stored order: the conversation's `pi.inbox` submissions first, then inputs
 * still waiting for the room's sandbox. This is what is queued, not a prediction of which runs next.
 */
export function queuedInputs(
  inbox: Readonly<InboxState> | undefined,
  pending: readonly { from: string; text: string; whenBusy: "steer" | "followUp" }[] = [],
): QueuedInput[] {
  const queued: QueuedInput[] = [];
  for (const item of inbox?.items ?? []) {
    if (item.mode === "write") continue;
    const entry = item.entry;
    const data =
      entry?.kind === MessageEntry.kind && typeof entry.data === "object" && entry.data !== null
        ? (entry.data as { from?: unknown }).from
        : undefined;
    const from = typeof data === "string" ? data : "input";
    queued.push({ from, text: inputText(item.content, from), mode: item.mode });
  }
  for (const item of pending) {
    queued.push({ from: item.from, text: item.text, mode: item.whenBusy, waiting: "sandbox" });
  }
  return queued;
}

/**
 * An entry as a message: an input, a passive note, or the answer that ended a run (or why it failed).
 * Anything else (tool calls, thinking) isn't one.
 */
export function messageOf(entry: EntryRecord, answerer = "manager"): Message | undefined {
  const message = entry.model?.[0];
  if (message?.role === "user" && (MessageEntry.is(entry) || NoticeEntry.is(entry))) {
    const notice = NoticeEntry.is(entry);
    const from = notice ? "board" : entry.data.from;
    const text = inputText(message.content, from);
    return { from, at: message.timestamp, text, ...(notice && { notice }) };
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
    return part.type === "toolCall" ? [{ id: part.id, line: callLine(part) }] : [];
  });
}

/** A tool call as a line: the tool, then its first text argument (`bash  bun test`). */
export function callLine({ name, arguments: args }: { name: string; arguments: object }): string {
  const argument = Object.values(args).find((value) => typeof value === "string");
  return argument ? `${name}  ${argument.trim().split("\n")[0]}` : name;
}
