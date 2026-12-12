import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "../theme.ts";

/** A column of the frame: lines to show, or `rows` lines it lays out itself (`fill`), like the detail column. */
export type Column =
  | {
      /** Interior width. Ignored for the last column, which fills the rest. */
      width: number;
      render(width: number): string[];
      /** The line to keep in view when the content is taller than the column, like the selected row. */
      scrollTo?: number;
    }
  | { width: number; fill(width: number, rows: number): string[] };

export interface FrameOptions {
  /** Laid over the top border, at its start. */
  title: string;
  /** Laid over the bottom border, at its end. */
  status: string;
  /** Whether the first column may be dropped before the others on a narrow screen. */
  dropFirst: boolean;
}

/**
 * The narrowest the last column gets before a column is dropped.
 * Design: on narrow screens the sidebar goes first (unless it has focus), so the list and detail stay together.
 */
const MIN_LAST = 30;

/**
 * Columns side by side in one rounded box, with thin dividers between them. The title sits in the top border,
 * the status in the bottom one. Columns that don't fit are dropped: the first one when allowed, then from the right.
 */
export function renderFrame(all: Column[], width: number, height: number, options: FrameOptions): string[] {
  const columns = fitting(all, width, options.dropFirst);
  const fixed = sum(columns.slice(0, -1).map((column) => column.width + 3));
  const widths = columns.map((column, i) => (i === columns.length - 1 ? width - 4 - fixed : column.width));
  const rows = Math.max(0, height - 2);
  const cells = columns.map((column, i) => visibleLines(column, widths[i] ?? 0, rows));

  const rule = (join: string) => widths.map((w) => "─".repeat(w + 2)).join(join);
  const last = cells.length - 1;
  const body = Array.from({ length: rows }, (_, row) => {
    // A last-column row that is `RULE` runs edge to edge, joined to the divider and the border: `├────┤`.
    const ruled = cells[last]?.[row] === RULE;
    const cell = (lines: string[], i: number) =>
      i === last && ruled ? "" : truncateToWidth(lines[row] ?? "", widths[i] ?? 0, "…", true);
    const before = cells.map(cell).slice(0, last);
    if (!ruled) return theme.line("│ ") + cells.map(cell).join(theme.line(" │ ")) + theme.line(" │");
    const start = before.length
      ? theme.line("│ ") + before.join(theme.line(" │ ")) + theme.line(" ├")
      : theme.line("├");
    return start + theme.line(`${"─".repeat((widths[last] ?? 0) + 2)}┤`);
  });
  const top = `╭${rule("┬")}╮`;
  const bottom = `╰${rule("┴")}╯`;
  return [
    options.title ? overlay(top, ` ${options.title} `, "start") : theme.line(top),
    ...body,
    options.status ? overlay(bottom, ` ${options.status} `, "end") : theme.line(bottom),
  ];
}

/** A line a column returns to be drawn as a rule across it, joined to the frame on both sides. */
export const RULE = "\0rule";

/** Each column takes its width and a divider; the box adds a border on each side. */
function fitting(all: Column[], width: number, dropFirst: boolean): Column[] {
  const need = (columns: Column[]) => sum(columns.slice(0, -1).map((column) => column.width + 3)) + 4 + MIN_LAST;
  let columns = all;
  if (dropFirst && need(columns) > width) columns = columns.slice(1);
  while (columns.length > 1 && need(columns) > width) columns = columns.slice(0, -1);
  return columns;
}

function visibleLines(column: Column, width: number, rows: number): string[] {
  if ("fill" in column) return column.fill(width, rows);
  return inView(column.render(width), column.scrollTo ?? 0, rows);
}

/** `rows` of `lines`, starting where `line` is in view. */
export function inView(lines: string[], line: number, rows: number): string[] {
  const start = Math.max(0, Math.min(line - rows + 1, lines.length - rows));
  return lines.slice(start, start + rows);
}

/**
 * Where a part of a column is scrolled: a line, or `end` to follow the newest one, as transcripts do
 * until scrolled up. `max` is set on render, so keys stay in range.
 */
export interface Scroll {
  offset: number | "end";
  max: number;
}

export const scrollTop = (): Scroll => ({ offset: 0, max: 0 });
export const scrollEnd = (): Scroll => ({ offset: "end", max: 0 });

/** Scrolls by `step` lines; one that followed the newest line follows it again once back at the bottom. */
export function scrollBy(scroll: Scroll, step: number, follows: boolean): void {
  const from = scroll.offset === "end" ? scroll.max : scroll.offset;
  const to = Math.max(0, Math.min(scroll.max, from + step));
  scroll.offset = follows && to === scroll.max ? "end" : to;
}

/** What a detail column shows: `head` stays at the top, `foot` on the bottom edge, and `body` scrolls between. */
export interface Detail {
  head: string[];
  body: (width: number) => string[];
  foot?: string[];
}

/** The column on the right: `detail` laid out in the rows there are, its body scrolled to `scroll`. */
export function detailColumn(scroll: Scroll, focused: boolean, detail: (width: number) => Detail | undefined): Column {
  return {
    width: 0,
    fill: (width, rows) => {
      const shown = detail(width);
      if (!shown) return [];
      const { head, body, foot = [] } = shown;
      return [...head, ...scrollArea(body, width, rows - head.length - foot.length, scroll, focused), ...foot];
    },
  };
}

/**
 * Exactly `rows` lines of `render`'s output, from where `scroll` is. When they don't all fit, the text narrows by two
 * columns for a scrollbar on the right: a thumb on a faint track, brighter while the area has focus.
 */
export function scrollArea(
  render: (width: number) => string[],
  width: number,
  rows: number,
  scroll: Scroll,
  focused: boolean,
): string[] {
  if (rows <= 0) return [];
  const all = render(width);
  if (all.length <= rows) {
    scroll.max = 0;
    return [...all, ...Array<string>(rows - all.length).fill("")];
  }
  // Design: the scrollbar only appears when the text overflows, and the text rewraps two columns narrower for it.
  const lines = render(width - 2);
  const max = Math.max(0, lines.length - rows);
  scroll.max = max;
  const start = scroll.offset === "end" ? max : Math.min(scroll.offset, max);
  const thumb = Math.max(1, Math.round((rows * rows) / lines.length));
  const at = max ? Math.round((start / max) * (rows - thumb)) : 0;
  const bar = (row: number) =>
    row >= at && row < at + thumb ? (focused ? theme.text : theme.muted)("┃") : theme.line("│");
  return Array.from(
    { length: rows },
    (_, row) => `${truncateToWidth(lines[start + row] ?? "", width - 2, "…", true)} ${bar(row)}`,
  );
}

/** A border with `text` laid over it, two columns in from one end. */
function overlay(border: string, text: string, end: "start" | "end"): string {
  const w = visibleWidth(text);
  if (end === "start") return theme.line(border.slice(0, 2)) + text + theme.line(border.slice(2 + w));
  return theme.line(border.slice(0, border.length - 2 - w)) + text + theme.line(border.slice(-2));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
