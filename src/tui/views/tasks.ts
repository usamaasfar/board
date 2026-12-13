import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "../../theme.ts";
import type { StatusKind, Task } from "../../types.ts";
import { type Column, type Scroll, scrollArea } from "../frame.ts";
import { markdownTheme, statusGlyph, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/** Tasks with one status: glyph, id, title, then its room or age. */
export function taskList(tasks: Task[], kind: StatusKind, selected: number, focused: boolean, status: string): Column {
  return listColumn(tasks, selected, focused, `No ${status} tasks`, (task, width) => {
    const title = kind === "canceled" ? theme.dim(task.title) : rowText(task.title);
    // Design: the room working on it; a task with none shows its age instead, so the column is never empty.
    // Tasks never show what the agents are doing; that lives in the room.
    const where = task.room === undefined ? theme.dim(ago(task.updatedAt).padStart(3)) : theme.text(`#${task.room}`);
    return spread(`${statusGlyph(kind)} ${theme.dim(task.id.padEnd(6))}${title}`, where, width);
  });
}

export interface TaskDetail {
  task?: Task;
  kind: StatusKind;
  scroll: Scroll;
  focused: boolean;
}

/** A task as a page: id and status, the title, the description scrolling, and its fields on the bottom edge. */
export function taskDetail({ task, kind, scroll, focused }: TaskDetail): Column {
  return {
    width: 0,
    fill: (width, rows) => {
      if (!task) return [];
      const head = header(task, kind, width, focused);
      const foot = ["", ...fields(task, width)];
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
 * The fields, side by side: `#3  ·  created 1h  ·  updated 2m`.
 * When that doesn't fit, the room takes one line and the dates the next.
 */
function fields(task: Task, width: number): string[] {
  const where = task.room === undefined ? theme.dim("no room") : theme.text(`#${task.room}`);
  const sep = theme.dim("  ·  ");
  const dates = [
    `${theme.dim("created")} ${theme.muted(ago(task.createdAt))}`,
    `${theme.dim("updated")} ${theme.muted(ago(task.updatedAt))}`,
  ].join(sep);
  const line = where + sep + dates;
  if (visibleWidth(line) <= width) return [line];
  return [truncateToWidth(where, width, "…"), truncateToWidth(dates, width, "…")];
}
