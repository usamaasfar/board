import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { StatusKind, Task } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import { type Column, type Scroll, scrollArea } from "../frame.ts";
import { author, markdownTheme, statusGlyph, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/** Tasks with one status: the status glyph, id, title, then the assignees, or the age when nobody has it. */
export function taskList(tasks: Task[], kind: StatusKind, selected: number, focused: boolean, status: string): Column {
  return listColumn(tasks, selected, focused, `No ${status} tasks`, (task, width) => {
    const title = kind === "canceled" ? theme.dim(task.title) : rowText(task.title);
    // Design: the assignee in their pastel; an unassigned task shows its age instead, so the column is never empty.
    // Tasks never show what the agent is doing; that lives in the session.
    const [first, ...more] = task.assignees;
    const right = first
      ? author(first) + (more.length ? theme.dim(` +${more.length}`) : "")
      : theme.dim(ago(task.updatedAt).padStart(3));
    return spread(`${statusGlyph(kind)} ${theme.dim(task.id.padEnd(6))}${title}`, right, width);
  });
}

/**
 * A task as a page: `t-12 · ◐ working` and the title stay put, the description scrolls between them and the
 * fields on the bottom edge.
 */
export function taskDetail(task: Task | undefined, kind: StatusKind, scroll: Scroll, focused: boolean): Column {
  return {
    width: 0,
    render: () => [],
    fill: (width, rows) => {
      if (!task) return [];
      const head = header(task, kind, width, focused);
      const foot = ["", ...fields(task, width)];
      const body = scrollArea(
        (w) => ["", ...description(task, w)],
        width,
        rows - head.length - foot.length,
        scroll.offset,
        focused,
      );
      scroll.max = body.max;
      const gap = Array<string>(Math.max(0, rows - head.length - body.lines.length - foot.length)).fill("");
      return [...head, ...body.lines, ...gap, ...foot];
    },
  };
}

/** `t-12 · ◐ working    2m`, then the title in bold. */
function header(task: Task, kind: StatusKind, width: number, focused: boolean): string[] {
  const status = `${statusGlyph(kind)} ${(focused ? theme.text : theme.muted)(task.status)}`;
  const left = `${theme.dim(task.id)} ${theme.dim("·")} ${status}`;
  const title = kind === "canceled" ? theme.dim(task.title) : theme.strong(task.title);
  return [spread(left, theme.dim(ago(task.updatedAt)), width), title];
}

/** Parsed once per board snapshot, not on every spinner frame. */
const parsed = new WeakMap<Task, Markdown>();

function description(task: Task, width: number): string[] {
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
