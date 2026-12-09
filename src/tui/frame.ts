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
  const body = Array.from(
    { length: rows },
    (_, row) =>
      theme.line("│ ") +
      cells.map((lines, i) => truncateToWidth(lines[row] ?? "", widths[i] ?? 0, "…", true)).join(theme.line(" │ ")) +
      theme.line(" │"),
  );
  return [
    overlay(`╭${rule("┬")}╮`, ` ${options.title} `, "start"),
    ...body,
    overlay(`╰${rule("┴")}╯`, ` ${options.status} `, "end"),
  ];
}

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
  const lines = column.render(width);
  const start = Math.max(0, Math.min((column.scrollTo ?? 0) - rows + 1, lines.length - rows));
  return lines.slice(start, start + rows);
}

/**
 * Where the detail column is scrolled: a line, or `end` to follow the newest one, as transcripts and threads do
 * until scrolled up. `max` is set on render, so keys stay in range.
 */
export interface Scroll {
  offset: number | "end";
  max: number;
}

/** Scrolls by `step` lines; back at the bottom it follows the newest line again. */
export function scrollBy(scroll: Scroll, step: number): void {
  const from = scroll.offset === "end" ? scroll.max : scroll.offset;
  const to = Math.max(0, Math.min(scroll.max, from + step));
  scroll.offset = to === scroll.max && step > 0 ? "end" : to;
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
      const area = scrollArea(body, width, rows - head.length - foot.length, scroll.offset, focused);
      scroll.max = area.max;
      const gap = Array<string>(Math.max(0, rows - head.length - area.lines.length - foot.length)).fill("");
      return [...head, ...area.lines, ...gap, ...foot];
    },
  };
}

interface ScrollArea {
  lines: string[];
  /** The most it can scroll: lines that don't fit. */
  max: number;
}

/**
 * `rows` lines of `render`'s output from `offset`. When they don't all fit, the text narrows by two columns
 * for a scrollbar on the right: a thumb on a faint track, brighter while the area has focus.
 */
function scrollArea(
  render: (width: number) => string[],
  width: number,
  rows: number,
  offset: number | "end",
  focused: boolean,
): ScrollArea {
  if (rows <= 0) return { lines: [], max: 0 };
  const all = render(width);
  if (all.length <= rows) return { lines: all, max: 0 };
  // Design: the scrollbar only appears when the text overflows, and the text rewraps two columns narrower for it.

  const lines = render(width - 2);
  const max = lines.length - rows;
  const start = offset === "end" ? max : Math.min(offset, max);
  const thumb = Math.max(1, Math.round((rows * rows) / lines.length));
  const at = Math.round((start / max) * (rows - thumb));
  const bar = (row: number) =>
    row >= at && row < at + thumb ? (focused ? theme.text : theme.muted)("┃") : theme.line("│");
  return {
    lines: Array.from(
      { length: rows },
      (_, row) => `${truncateToWidth(lines[start + row] ?? "", width - 2, "…", true)} ${bar(row)}`,
    ),
    max,
  };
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
