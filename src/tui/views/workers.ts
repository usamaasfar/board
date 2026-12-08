import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Activity, Session, Task, Worker } from "../../contract/index.ts";
import type { Column } from "../frame.ts";
import { ago, field, spread } from "../text.ts";
import { emphasis, statusIcon, theme } from "../theme.ts";
import { listColumn } from "./list.ts";

/** `tasks` resolves what each session is working on. */
export function sessionList(sessions: Session[], tasks: Task[], selected: number, focused: boolean): Column {
  return listColumn(sessions, selected, focused, (session, isSelected, width) => {
    const task = tasks.find((task) => task.id === session.task);
    return [
      spread(
        `${statusIcon(task?.status ?? "running")} ${emphasis(session.id, isSelected)}`,
        theme.dim(ago(session.startedAt)),
        width,
      ),
      theme.dim(task?.title ?? ""),
    ];
  });
}

/** The selected session's live activity, or the worker's profile when it has none running. */
export function sessionDetail(worker: Worker, session: Session | undefined, task: Task | undefined): Column {
  return {
    width: 40,
    scrollTo: "end",
    render: (width) => (session ? activity(session, task, width) : profile(worker, width)),
  };
}

function activity(session: Session, task: Task | undefined, width: number): string[] {
  const lines = [theme.strong(task?.title ?? session.task)];
  session.activity.forEach((entry, i) => {
    const followsTool = entry.kind === "tool" && session.activity[i - 1]?.kind === "tool";
    if (!followsTool) lines.push("");
    lines.push(...(entry.kind === "text" ? wrapTextWithAnsi(entry.text, width).map(theme.text) : tool(entry)));
  });
  return lines;
}

function tool(call: Extract<Activity, { kind: "tool" }>): string[] {
  const head = `${theme.dim(call.name.padEnd(5))} ${theme.text(call.args)}`;
  if (call.output === undefined) return [head];
  const style = call.failed ? theme.error : theme.dim;
  return [head, ...call.output.split("\n").map((line) => `      ${style(line)}`)];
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
