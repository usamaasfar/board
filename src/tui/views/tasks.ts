import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { StatusKind, Task } from "../../shared/tasks.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { markdownTheme, statusGlyph, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { theme } from "../theme.ts";
import { listColumn, rowText } from "./list.ts";

/** Tasks with one status: glyph, id, title, then its age. */
export function taskList(tasks: Task[], kind: StatusKind, selected: number, focused: boolean, status: string): Column {
  return listColumn(tasks, selected, focused, `No ${status} tasks`, (task, width) => {
    const title = kind === "canceled" ? theme.dim(task.title) : rowText(task.title);
    // Design: tasks don't belong to rooms, so the column shows the task's age and a task has no open-room action.
    // Tasks never show what the workers are doing; that lives in the room.
    const age = theme.dim(ago(task.updatedAt).padStart(3));
    const prefix = `${statusGlyph(kind)} ${theme.dim(task.id.padEnd(6))}`;
    const readableTitle = Math.min(visibleWidth(title), 20);
    return spread(
      `${prefix}${title}`,
      visibleWidth(prefix) + readableTitle + 2 + visibleWidth(age) <= width ? age : "",
      width,
    );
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
  return detailColumn(scroll, focused, (width) => {
    if (!task) return undefined;
    return {
      head: header(task, kind, width, focused),
      body: (w) => ["", ...describe(task, w)],
      foot: ["", ...fields(task, width)],
    };
  });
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

/** The dates, side by side: `created 1h  ·  updated 2m`. */
function fields(task: Task, width: number): string[] {
  const dates = [
    `${theme.dim("created")} ${theme.muted(ago(task.createdAt))}`,
    `${theme.dim("updated")} ${theme.muted(ago(task.updatedAt))}`,
  ].join(theme.dim("  ·  "));
  return [truncateToWidth(dates, width, "…")];
}
