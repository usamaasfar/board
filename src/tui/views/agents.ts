import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Agent, ConversationView, Session } from "../../contract/index.ts";
import { activity, emphasis, theme } from "../../theme.ts";
import { type Part, parts } from "../../transcript.ts";
import type { Column } from "../frame.ts";
import { ago, field, spread } from "../text.ts";
import { listColumn } from "./list.ts";

/** An agent's sessions; `busy` says which are working on a run. */
export function sessionList(sessions: Session[], busy: Set<string>, selected: number, focused: boolean): Column {
  return listColumn(sessions, selected, focused, (session, isSelected, width) => [
    spread(
      `${activity(busy.has(session.id))} ${emphasis(session.id, isSelected)}`,
      theme.dim(ago(session.startedAt)),
      width,
    ),
    theme.dim(`${busy.has(session.id) ? "working" : "idle"} · ${session.workspace ?? "cwd"}`),
  ]);
}

/** The selected session's transcript, live, or the agent's profile while it has no session. */
export function sessionDetail(agent: Agent, view: ConversationView | undefined, unavailable = false): Column {
  return {
    width: 40,
    scrollTo: "end",
    render: (width) => {
      const lines = view ? parts(view).flatMap((part) => render(part, width)) : profile(agent, width);
      if (unavailable) lines.push(theme.dim("Transcript disconnected. Reselect the session to retry."));
      return lines;
    },
  };
}

/** One part as lines: input the session got, its text and tool calls, and the last lines of tool output. */
function render(part: Part, width: number): string[] {
  const wrap = (text: string, style: (line: string) => string) => wrapTextWithAnsi(text, width).map(style);
  switch (part.kind) {
    case "input":
      return ["", theme.dim("input"), ...wrap(part.text, theme.strong)];
    case "text":
      return ["", ...wrap(part.text, theme.text)];
    case "call":
      return ["", `${theme.dim(part.name.padEnd(5))} ${theme.text(part.summary)}`];
    case "output": {
      const style = part.error ? theme.error : theme.dim;
      const lines = part.text.trimEnd().split("\n");
      const shown = lines.slice(-4).map((line) => `      ${style(line)}`);
      return lines.length > 4 ? [`      ${theme.dim(`… ${lines.length - 4} more lines`)}`, ...shown] : shown;
    }
  }
}

function profile(agent: Agent, width: number): string[] {
  return [
    theme.strong(agent.name),
    "",
    ...wrapTextWithAnsi(agent.role, width).map(theme.text),
    "",
    field("model", theme.text(agent.model)),
    field("thinking", theme.text(agent.thinking)),
    field("workspace", theme.text(agent.workspace ?? "cwd")),
    field("mcp", theme.text(agent.mcp.join(", ") || "none")),
  ];
}
