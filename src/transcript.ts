/** A session's transcript as plain parts, shared by the CLI and the TUI. */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { LiveState } from "@earendil-works/pi-durable";
import type { ConversationView } from "./contract/index.ts";

export type Part =
  | { kind: "input"; text: string }
  | { kind: "text"; text: string }
  | { kind: "call"; name: string; summary: string }
  | { kind: "output"; text: string; error: boolean };

/** Everything in the view's window, then the answer streaming in and the output of running tools. */
export function parts(view: ConversationView): Part[] {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const messages = view.entries.flatMap((entry) => entry.model ?? []);
  const streaming = live?.generation?.message as AssistantMessage | undefined;
  const all = [...messages, ...(streaming ? [streaming] : [])].flatMap(partsOf);
  for (const tool of live?.tools ?? [])
    if (tool.status === "running" && tool.output) all.push({ kind: "output", text: tool.output, error: false });
  return all;
}

/** The last text the session wrote: its answer, once a run ends. */
export function lastText(view: ConversationView): string | undefined {
  return parts(view).findLast((part) => part.kind === "text")?.text;
}

function partsOf(message: Message): Part[] {
  switch (message.role) {
    case "user":
      return [{ kind: "input", text: typeof message.content === "string" ? message.content : textOf(message.content) }];
    case "assistant":
      return message.content.flatMap((part): Part[] => {
        if (part.type === "text") return part.text ? [{ kind: "text", text: part.text }] : [];
        if (part.type === "toolCall") return [{ kind: "call", name: part.name, summary: summary(part.arguments) }];
        return [];
      });
    case "toolResult":
      return [{ kind: "output", text: textOf(message.content), error: message.isError }];
    default:
      return [];
  }
}

/** A tool call's arguments on one line: the first string value, which is the path or command for Pi's tools. */
function summary(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === "string");
  return typeof first === "string" ? (first.split("\n")[0] ?? "") : JSON.stringify(args);
}

function textOf(content: readonly { type: string; text?: string }[]): string {
  return content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
}
