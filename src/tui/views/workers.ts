import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { LiveState } from "@earendil-works/pi-durable";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ConversationView, Session, Worker } from "../../contract/index.ts";
import type { Column } from "../frame.ts";
import { ago, field, spread } from "../text.ts";
import { activity, emphasis, theme } from "../theme.ts";
import { listColumn } from "./list.ts";

/** A worker's sessions; `busy` says which are working on a run. */
export function sessionList(sessions: Session[], busy: Set<string>, selected: number, focused: boolean): Column {
  return listColumn(sessions, selected, focused, (session, isSelected, width) => [
    spread(
      `${activity(busy.has(session.id))} ${emphasis(session.id, isSelected)}`,
      theme.dim(ago(session.startedAt)),
      width,
    ),
    theme.dim(busy.has(session.id) ? "working" : "idle"),
  ]);
}

/** The selected session's transcript, live, or the worker's profile while it has no session. */
export function sessionDetail(worker: Worker, view: ConversationView | undefined, unavailable = false): Column {
  return {
    width: 40,
    scrollTo: "end",
    render: (width) => {
      const lines = view ? transcript(view, width) : profile(worker, width);
      if (unavailable) lines.push(theme.dim("Transcript disconnected. Reselect the session to retry."));
      return lines;
    },
  };
}

function transcript(view: ConversationView, width: number): string[] {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const messages = view.entries.flatMap((entry) => entry.model ?? []);
  const streaming = live?.generation?.message as AssistantMessage | undefined;
  const lines = [...messages, ...(streaming ? [streaming] : [])].flatMap((message) => render(message, width));
  const running = (live?.tools ?? []).filter((tool) => tool.status === "running" && tool.output);
  for (const tool of running) lines.push(...output(tool.output ?? ""));
  return lines;
}

/** One message as lines: text and tool calls of the agent, input it got, and tool results. */
function render(message: Message, width: number): string[] {
  const wrap = (text: string, style: (line: string) => string) => wrapTextWithAnsi(text, width).map(style);
  switch (message.role) {
    case "user": {
      const text = typeof message.content === "string" ? message.content : textOf(message.content);
      return ["", theme.dim("input"), ...wrap(text, theme.strong)];
    }
    case "assistant":
      return message.content.flatMap((part) => {
        if (part.type === "text") return part.text ? ["", ...wrap(part.text, theme.text)] : [];
        if (part.type === "toolCall")
          return ["", `${theme.dim(part.name.padEnd(5))} ${theme.text(summary(part.arguments))}`];
        return [];
      });
    case "toolResult": {
      const style = message.isError ? theme.error : theme.dim;
      return output(textOf(message.content), style);
    }
    default:
      return [];
  }
}

/** The last few lines of a tool's output, indented under its call. */
function output(text: string, style = theme.dim): string[] {
  const lines = text.trimEnd().split("\n");
  const shown = lines.slice(-4).map((line) => `      ${style(line)}`);
  return lines.length > 4 ? [`      ${theme.dim(`… ${lines.length - 4} more lines`)}`, ...shown] : shown;
}

/** A tool call's arguments on one line: the first string value, which is the path or command for Pi's tools. */
function summary(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === "string");
  return typeof first === "string" ? (first.split("\n")[0] ?? "") : JSON.stringify(args);
}

function textOf(content: readonly { type: string; text?: string }[]): string {
  return content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
}

function profile(worker: Worker, width: number): string[] {
  return [
    theme.strong(worker.name),
    "",
    ...wrapTextWithAnsi(worker.role, width).map(theme.text),
    "",
    field("model", theme.text(worker.model)),
    field("thinking", theme.text(worker.thinking)),
  ];
}
