import { Markdown, parseColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Label, StatusKind, Task } from "../../contract/index.ts";
import { paint, theme } from "../../theme.ts";
import { type Column, type Scroll, scrollArea } from "../frame.ts";
import { author, markdownTheme, statusGlyph, textStyles } from "../style.ts";
import { ago, field, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/** Tasks with one status: glyph, id, title, labels, then assignee or age. */
export function taskList(
  tasks: Task[],
  kind: StatusKind,
  selected: number,
  focused: boolean,
  status: string,
  labels: Label[],
): Column {
  return listColumn(tasks, selected, focused, `No ${status} tasks`, (task, width) => {
    const title = kind === "canceled" ? theme.dim(task.title) : rowText(task.title);
    // Design: the assignee in their pastel; an unassigned task shows its age instead, so the column is never empty.
    // Tasks never show what the agent is doing; that lives in the session.
    const [first, ...more] = task.assignees;
    const who = first
      ? author(first) + (more.length ? theme.dim(` +${more.length}`) : "")
      : theme.dim(ago(task.updatedAt).padStart(3));
    const tags = truncateToWidth(labelText(task, labels), Math.floor(width / 3), "…");
    return spread(
      `${statusGlyph(kind)} ${theme.dim(task.id.padEnd(6))}${title}`,
      tags ? `${tags}  ${who}` : who,
      width,
    );
  });
}

export interface TaskDetail {
  task?: Task;
  labels: Label[];
  kind: StatusKind;
  scroll: Scroll;
  focused: boolean;
}

/** A task as a page: id and status, the title, the description scrolling, and its fields on the bottom edge. */
export function taskDetail({ task, labels, kind, scroll, focused }: TaskDetail): Column {
  return {
    width: 0,
    fill: (width, rows) => {
      if (!task) return [];
      const head = header(task, kind, width, focused);
      const tags = task.labels.length ? [truncateToWidth(field("labels", labelText(task, labels)), width, "…")] : [];
      const foot = ["", ...tags, ...fields(task, width)];
      const description = (w: number) => ["", ...describe(task, w)];
      return [...head, ...scrollArea(description, width, rows - head.length - foot.length, scroll, focused), ...foot];
    },
  };
}

/** `t-12 · ◐ working    2m`, then the title in bold. Both stay put while the task scrolls. */
function header(task: Task, kind: StatusKind, width: number, focused: boolean): string[] {
  const status = `${statusGlyph(kind)} ${(focused ? theme.text : theme.muted)(task.status)}`;
  const left = `${theme.dim(task.id)} ${theme.dim("·")} ${status}`;
  const title = kind === "canceled" ? theme.dim(task.title) : theme.strong(task.title);
  return [spread(left, theme.dim(ago(task.updatedAt)), width), title];
}

/** Parsed once per board snapshot, not on every spinner frame. */
const parsed = new WeakMap<Task, Markdown>();

function describe(task: Task, width: number): string[] {
  if (!task.description) return [theme.dim("No description.")];
  let markdown = parsed.get(task);
  if (!markdown) {
    markdown = new Markdown(task.description, 0, 0, markdownTheme, textStyles.message);
    parsed.set(task, markdown);
  }
  return [...markdown.render(width)];
}

/**
 * The fields, side by side: `frontender-2, tester-1  ·  created 1h  ·  updated 2m`.
 * When that doesn't fit, the assignees take one line and the dates the next.
 */
function fields(task: Task, width: number): string[] {
  const who = task.assignees.length
    ? task.assignees.map((session) => author(session)).join(theme.dim(", "))
    : theme.dim("unassigned");
  const sep = theme.dim("  ·  ");
  const dates = [
    `${theme.dim("created")} ${theme.muted(ago(task.createdAt))}`,
    `${theme.dim("updated")} ${theme.muted(ago(task.updatedAt))}`,
  ].join(sep);
  const line = who + sep + dates;
  if (visibleWidth(line) <= width) return [line];
  return [truncateToWidth(who, width, "…"), truncateToWidth(dates, width, "…")];
}

function labelText(task: Task, labels: Label[]): string {
  return task.labels
    .map((name) => {
      const color = labels.find((label) => label.name === name)?.color;
      return color ? paint({ fg: parseColor(color) })(name) : theme.dim(name);
    })
    .join(theme.dim(", "));
}
