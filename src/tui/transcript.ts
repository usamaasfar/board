/** A conversation as the TUI shows it: what reached it, its answers, its tool calls, and what streams in. */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  CompactionEntry,
  type ConversationView,
  type LiveState,
  ToolResultEntry,
} from "@earendil-works/pi-durable";

interface ToolCall {
  kind: "tool";
  name: string;
  /** Its main argument on one line: the path or command for Pi's tools. */
  summary: string;
  status: "running" | "ok" | "error";
  /** The result, or the output so far while running. */
  output: string;
}

export type Item =
  /** A message that reached it: from `user`, `manager` or a session, at epoch ms. */
  | { kind: "message"; from: string; text: string; at: number }
  | { kind: "thinking"; text: string }
  | { kind: "text"; text: string }
  | ToolCall
  | { kind: "error"; text: string }
  | { kind: "compacted" };

/** Everything in the view's window, then the answer streaming in and the output of running tools. */
export function transcript(view: ConversationView): Item[] {
  const items: Item[] = [];
  const calls = new Map<string, ToolCall>();

  const assistant = (message: AssistantMessage) => {
    for (const part of message.content) {
      if (part.type === "thinking" && part.thinking) items.push({ kind: "thinking", text: part.thinking });
      else if (part.type === "text" && part.text) items.push({ kind: "text", text: part.text });
      else if (part.type === "toolCall") {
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
    // Pi Durable wraps its diagnostics in `<harness>` tags.
    call.output = textOf(message.content).replace(/^<\/?harness>$/gm, "");
  };

  for (const entry of view.entries) {
    const message = entry.model?.[0] as Message | undefined;
    if (entry.kind === "board.message")
      items.push({ kind: "message", ...(entry.data as { from: string; text: string; at: number }) });
    else if (CompactionEntry.is(entry)) items.push({ kind: "compacted" });
    else if (AssistantEntry.is(entry) && message?.role === "assistant") assistant(message);
    else if (ToolResultEntry.is(entry) && message?.role === "toolResult") result(message);
  }

  const live = view.docs["pi.live"] as LiveState | undefined;
  const streaming = live?.generation?.message as AssistantMessage | undefined;
  if (streaming) assistant(streaming);
  for (const slot of live?.tools ?? []) {
    const call = calls.get(slot.callId);
    if (call?.status === "running" && slot.output) call.output = slot.output;
  }
  return items;
}

/** A tool call's arguments on one line: the first string value, which is the path or command for Pi's tools. */
function summary(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === "string");
  return typeof first === "string" ? (first.split("\n")[0] ?? "") : JSON.stringify(args);
}

function textOf(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
}
