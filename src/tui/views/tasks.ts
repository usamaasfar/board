import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Message, StatusKind, Task } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import { type Column, type Scroll, scrollArea } from "../frame.ts";
import { author, markdownTheme, statusGlyph, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { conversation } from "./channels.ts";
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

/** The halves of the task page, each scrolled on its own. */
interface TaskScroll {
  task: Scroll;
  /** Follows the newest comment until scrolled up. */
  comments: Scroll;
}

export interface TaskDetail {
  task?: Task;
  kind: StatusKind;
  comments: Message[];
  scroll: TaskScroll;
  /** The half with focus, if one has it. */
  focus?: keyof TaskScroll;
}

/**
 * A task as a page split in two equal halves that scroll on their own. The top half is the task: id and status,
 * the title, the description, and its fields on its bottom edge. The bottom half is the comments, like a thread.
 */
export function taskDetail({ task, kind, comments, scroll, focus }: TaskDetail): Column {
  return {
    width: 0,
    fill: (width, rows) => {
      if (!task) return [];
      // Design: equal halves whatever the content, so the comments rule never moves while you read; no kanban.
      const half = Math.ceil(rows / 2);
      const head = header(task, kind, width, focus === "task");
      const foot = ["", ...fields(task, width), ""];
      const description = (w: number) => ["", ...describe(task, w)];
      const thread = (w: number) => [
        "",
        ...(comments.length ? conversation(comments, w) : [theme.dim("No comments yet.")]),
      ];
      return [
        ...head,
        ...scrollArea(description, width, half - head.length - foot.length, scroll.task, focus === "task"),
        ...foot,
        commentsRule(comments.length, width, focus === "comments"),
        ...scrollArea(thread, width, rows - half - 1, scroll.comments, focus === "comments"),
      ];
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

/** `Comments 3 ────`: the line between the halves, bright while the comments have focus. */
function commentsRule(count: number, width: number, focused: boolean): string {
  const label = count ? `Comments ${count}` : "Comments";
  const text = focused ? theme.strong(label) : theme.muted(label);
  return `${text} ${theme.line("─".repeat(Math.max(0, width - visibleWidth(label) - 1)))}`;
}
