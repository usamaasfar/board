/** A session's transcript as items, shared by the CLI and the TUI. */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  CompactionEntry,
  type LiveState,
  ToolResultEntry,
  type UsageState,
  UserEntry,
} from "@earendil-works/pi-durable";
import type { ConversationView } from "./contract/index.ts";
import { EventEntry, MANAGER } from "./events.ts";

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
  /** What the session was sent: by whom, about what (`t-7`, `api/23`), and when, in epoch ms. */
  | { kind: "input"; by: string; where?: string; text: string; at: number }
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
    const message = entry.model?.[0] as Message | undefined;
    if (CompactionEntry.is(entry)) items.push({ kind: "compacted" });
    else if (EventEntry.is(entry) && message?.role === "user") {
      const { by, where, text } = entry.data;
      items.push({ kind: "input", by, where, text, at: message.timestamp });
    } else if (UserEntry.is(entry) && message?.role === "user")
      items.push({ kind: "input", by: MANAGER, text: textOf(message.content), at: message.timestamp });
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

/** The last text the session wrote: its answer, once a run ends. */
export function lastText(view: ConversationView): string | undefined {
  return transcript(view).items.findLast((item) => item.kind === "text")?.text;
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
    const message = entry.model?.[0] as Message | undefined;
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
