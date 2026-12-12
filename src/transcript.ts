/** A conversation's transcript as items: a room's manager or a session. Shared by the server and the TUI. */
import type { AssistantMessage, Message as ModelMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  CompactionEntry,
  type ConversationView,
  defineEntry,
  type LiveState,
  ToolResultEntry,
  type UsageState,
} from "@earendil-works/pi-durable";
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

export interface ToolCall {
  kind: "tool";
  name: string;
  /** Its main argument on one line: the path or command for Pi's tools. */
  summary: string;
  status: "running" | "ok" | "error";
  /** The result, or the output so far while running. */
  output: string;
  /** Lines added and removed, for edits. */
  stats?: [added: number, removed: number];
}

export type Item =
  /** What reached it: from whom, and when, in epoch ms. */
  | { kind: "input"; by: string; text: string; at: number }
  /** `since` (epoch ms) is set while the model is still thinking. */
  | { kind: "thinking"; text: string; since?: number }
  | { kind: "text"; text: string }
  | ToolCall
  /** A model call failed, or was stopped. */
  | { kind: "error"; text: string }
  /** The context was summarized to make room. */
  | { kind: "compacted" };

export interface Transcript {
  items: Item[];
  /** The model is summarizing the context. */
  compacting: boolean;
}

/** Everything in the view's window, then the answer streaming in and the output of running tools. */
export function transcript(view: ConversationView): Transcript {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const items: Item[] = [];
  const calls = new Map<string, ToolCall>();

  const assistant = (message: AssistantMessage, streaming: boolean) => {
    const last = message.content.at(-1);
    for (const part of message.content) {
      if (part.type === "thinking") {
        const since = streaming && part === last ? message.timestamp : undefined;
        items.push({ kind: "thinking", text: part.thinking, since });
      } else if (part.type === "text" && part.text) {
        items.push({ kind: "text", text: part.text });
      } else if (part.type === "toolCall") {
        const call: ToolCall = {
          kind: "tool",
          name: part.name,
          summary: summary(part.arguments),
          status: "running",
          output: "",
        };
        calls.set(part.id, call);
        items.push(call);
      }
    }
    if (message.stopReason === "error")
      items.push({ kind: "error", text: message.errorMessage ?? "The model call failed." });
    else if (message.stopReason === "aborted") items.push({ kind: "error", text: "Stopped." });
  };
  const result = (message: ToolResultMessage) => {
    const call = calls.get(message.toolCallId);
    if (!call) return;
    call.status = message.isError ? "error" : "ok";
    // Pi Durable wraps its diagnostics (`[error] Tool bash was aborted`) in `<harness>` tags.
    call.output = textOf(message.content).replace(/^<\/?harness>$/gm, "");
    call.stats = diffStats(message.details);
  };

  for (const entry of view.entries) {
    const message = entry.model?.[0] as ModelMessage | undefined;
    if (CompactionEntry.is(entry)) items.push({ kind: "compacted" });
    else if (MessageEntry.is(entry))
      items.push({ kind: "input", by: entry.data.from, text: entry.data.text, at: entry.data.at });
    else if (AssistantEntry.is(entry) && message?.role === "assistant") assistant(message, false);
    else if (ToolResultEntry.is(entry) && message?.role === "toolResult") result(message);
  }

  const streaming = live?.generation?.message as AssistantMessage | undefined;
  if (streaming) assistant(streaming, true);
  for (const slot of live?.tools ?? []) {
    const call = calls.get(slot.callId);
    if (call?.status === "running" && slot.output) call.output = slot.output;
  }
  return { items, compacting: Boolean(live?.compactions?.length) };
}

/** What the session has cost so far, in dollars: its model calls and its tools. */
export function cost(view: ConversationView): number {
  const usage = view.docs["pi.usage"] as UsageState | undefined;
  if (!usage) return 0;
  return [...Object.values(usage.models), ...Object.values(usage.tools)].reduce((sum, { cost }) => sum + cost.total, 0);
}

/** Tokens in the context at the newest model call: what it read and what it wrote. */
export function contextTokens(view: ConversationView): number | undefined {
  for (const entry of view.entries.toReversed()) {
    const message = entry.model?.[0] as ModelMessage | undefined;
    if (CompactionEntry.is(entry)) return undefined;
    if (AssistantEntry.is(entry) && message?.role === "assistant") return message.usage.totalTokens;
  }
  return undefined;
}

/** A tool call's arguments on one line: the first string value, which is the path or command for Pi's tools. */
function summary(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === "string");
  return typeof first === "string" ? (first.split("\n")[0] ?? "") : JSON.stringify(args);
}

/** Lines added and removed, from the numbered diff Pi's edit tool reports (`+12 line`, `-12 line`). */
function diffStats(details: unknown): [number, number] | undefined {
  const diff = (details as { diff?: unknown } | undefined)?.diff;
  if (typeof diff !== "string") return undefined;
  const lines = diff.split("\n");
  return [lines.filter((line) => line.startsWith("+")).length, lines.filter((line) => line.startsWith("-")).length];
}

function textOf(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
}
