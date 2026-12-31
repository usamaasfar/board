import { stripVTControlCharacters as stripAnsi } from "node:util";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ListViewport } from "./list-viewport.ts";
import { theme } from "./theme.ts";

/** A scrollable span of rows within one rendered column. */
type RegisterWheel = (start: number, rows: number, wheel: (step: number) => void) => void;

/** A column of the frame: lines to show, or `rows` lines it lays out itself (`fill`), like the detail column. */
export type Column =
  | {
      /** Interior width. Ignored for the last column, which fills the rest. */
      width: number;
      render(width: number): string[];
      /** The line to keep in view when the content is taller than the column, like the selected row. */
      scrollTo?: number;
      viewport?: ListViewport;
      /** Lines pinned below the content when there is room for both. */
      foot?: { render(width: number): string[]; flush?: boolean };
    }
  | { width: number; fill(width: number, rows: number, registerWheel: RegisterWheel): string[] };

/** Lines pinned in a band above a suffix of the columns, right of the full-height columns before `from`. */
interface FrameHeader {
  /** Index of the first column under the band; earlier columns keep their full height beside it. */
  from: number;
  render(width: number): string[];
}

export interface FrameOptions {
  /** Laid over the top border, at its start. */
  title: string;
  /** Lines pinned in a band above the columns from `header.from` on, spanning them. */
  header?: FrameHeader;
  /** Receives the actual rendered interior rectangles, in screen coordinates. */
  registerWheel?: (x: number, y: number, width: number, rows: number, wheel: (step: number) => void) => void;
}

/** Columns side by side in one rounded box, with thin dividers and a title on the top border. */
export function renderFrame(columns: Column[], width: number, height: number, options: FrameOptions): string[] {
  if (width < 4 || !columns.length) return [];
  const fixed = sum(columns.slice(0, -1).map((column) => column.width + 3));
  const widths = columns.map((column, i) => (i === columns.length - 1 ? width - 4 - fixed : column.width));
  const from = options.header ? Math.max(0, Math.min(options.header.from, columns.length)) : columns.length;
  const headerWidth = Math.max(
    0,
    widths.slice(from).reduce((total, w) => total + Math.max(0, w) + 2, 0) + (columns.length - from) - 3,
  );
  const header =
    options.header && from < columns.length ? options.header.render(headerWidth).slice(0, Math.max(0, height - 3)) : [];
  const headerRows = header.length ? header.length + 1 : 0;
  const rows = Math.max(0, height - 2 - headerRows);
  let x = 1;
  const cells = columns.map((column, i) => {
    const columnWidth = Math.max(0, widths[i] ?? 0);
    const left = x;
    x += columnWidth + 3;
    // Columns left of the band keep their height; the rest start below it.
    const below = i < from ? 0 : headerRows;
    const bodyAt = i < from ? headerRows : 0;
    const columnRows = rows + headerRows - below;
    const visible = visibleLines(column, columnWidth, columnRows, (start, count, wheel) => {
      const top = Math.max(0, start);
      const bottom = Math.min(columnRows, start + count);
      if (bottom > top) options.registerWheel?.(left, top + 1 + below, columnWidth + 2, bottom - top, wheel);
    });
    return { ...visible, bodyAt };
  });

  const rule = (join: string) => widths.map((w) => "─".repeat(Math.max(0, w + 2))).join(join);
  const cell = (i: number, lineIndex: number) => {
    const column = cells[i];
    if (!column) return "";
    const { lines, flushFrom } = column;
    const line = lines[lineIndex] ?? "";
    const w = widths[i] ?? 0;
    return lineIndex >= flushFrom
      ? truncateToWidth(line, w + 2, "…", true)
      : ` ${truncateToWidth(line, w, "…", true)} `;
  };
  const borderOf = (plain: string[], i: number) => {
    const left = plain[i - 1]?.endsWith("─") ?? false;
    const right = plain[i]?.startsWith("─") ?? false;
    return theme.line(left && right ? "┼" : right ? "├" : left ? "┤" : "│");
  };
  const band = Array.from({ length: headerRows }, (_, t) => {
    const prefix = Array.from({ length: from }, (_, j) => cell(j, t));
    const plain = prefix.map(stripAnsi);
    let line = "";
    for (let j = 0; j < from; j++) line += borderOf(plain, j) + (prefix[j] ?? "");
    const leftRule = plain[from - 1]?.endsWith("─") ?? false;
    if (t < header.length) {
      const separator = theme.line(leftRule ? "┤" : "│");
      return `${line}${separator} ${truncateToWidth(header[t] ?? "", headerWidth, "…", true)} ${theme.line("│")}`;
    }
    const separator = theme.line(leftRule ? "┼" : "├");
    const suffix = widths
      .slice(from)
      .map((w) => "─".repeat(Math.max(0, w + 2)))
      .join("┬");
    return `${line}${separator}${theme.line(`${suffix}┤`)}`;
  });
  const body = Array.from({ length: rows }, (_, row) => {
    const inside = cells.map(({ bodyAt }, i) => cell(i, bodyAt + row));
    // A border meets a flush rule beside it with a junction: a plain `│` sits mid-cell and leaves a gap before `─`.
    const plain = inside.map(stripAnsi);
    return inside.map((text, i) => borderOf(plain, i) + text).join("") + borderOf(plain, inside.length);
  });
  const top = header.length
    ? `╭${widths
        .map((w, i) => "─".repeat(Math.max(0, w + 2)) + (i < widths.length - 1 ? (i + 1 <= from ? "┬" : "─") : ""))
        .join("")}╮`
    : `╭${rule("┬")}╮`;
  return [overlay(top, ` ${options.title} `), ...band, ...body, theme.line(`╰${rule("┴")}╯`)];
}

function visibleLines(column: Column, width: number, rows: number, registerWheel: RegisterWheel) {
  if ("fill" in column) return { lines: column.fill(width, rows, registerWheel), flushFrom: rows };
  const { viewport, foot } = column;
  const footer = foot?.render(foot.flush ? width + 2 : width) ?? [];
  const pinned = footer.length < rows ? footer : [];
  const bodyRows = rows - pinned.length;
  const lines = column.render(width);
  const at = column.scrollTo ?? 0;
  if (viewport) registerWheel(0, rows, viewport.wheel);
  const body = viewport ? viewport.view(lines, at, bodyRows) : inView(lines, at, bodyRows);
  return {
    lines: [...body, ...Array<string>(bodyRows - body.length).fill(""), ...pinned],
    flushFrom: foot?.flush ? bodyRows : rows,
  };
}

/** `rows` of `lines`, starting where `line` is in view. */
function inView(lines: string[], line: number, rows: number): string[] {
  const start = Math.max(0, Math.min(line - rows + 1, lines.length - rows));
  return lines.slice(start, start + rows);
}

/**
 * Where a part of a column is scrolled: a line, or `end` to follow the newest one, as transcripts and threads do
 * until scrolled up. `max` is set on render, so keys stay in range.
 */
export interface Scroll {
  offset: number | "end";
  max: number;
  follows: boolean;
}

export const scrollTop = (): Scroll => ({ offset: 0, max: 0, follows: false });
export const scrollEnd = (): Scroll => ({ offset: "end", max: 0, follows: true });

/** Scrolls by `step` lines; one that followed the newest line follows it again once back at the bottom. */
export function scrollBy(scroll: Scroll, step: number): void {
  const from = scroll.offset === "end" ? scroll.max : Math.min(scroll.offset, scroll.max);
  const to = Math.max(0, Math.min(scroll.max, from + step));
  scroll.offset = scroll.follows && to === scroll.max ? "end" : to;
  const cached = reflow.get(scroll);
  if (cached) cached.anchor = undefined;
}

/** What a detail column shows: `head` stays at the top, `foot` on the bottom edge, and `body` scrolls between. */
export interface Detail {
  head: string[];
  body: (width: number) => string[];
  /** Remove width-dependent decoration from a plain body line when anchoring reflow. */
  anchorLine?: (line: string) => string;
  foot?: string[] | ((rows: number) => { lines: string[]; wheel: (step: number) => void });
}

/** The column on the right: `detail` laid out in the rows there are, its body scrolled to `scroll`. */
export function detailColumn(scroll: Scroll, focused: boolean, detail: (width: number) => Detail | undefined): Column {
  return {
    width: 0,
    fill: (width, rows, registerWheel) => {
      const shown = detail(width);
      if (!shown) return [];
      const { head, body, foot, anchorLine } = shown;
      const pane = typeof foot === "function" ? foot(rows - head.length) : undefined;
      const footer = pane?.lines ?? (Array.isArray(foot) ? foot : []);
      const footStart = rows - footer.length;
      if (pane) registerWheel(footStart, footer.length, pane.wheel);
      registerWheel(0, pane ? footStart : rows, (step) => scrollBy(scroll, step));
      return [...head, ...scrollArea(body, width, footStart - head.length, scroll, focused, anchorLine), ...footer];
    },
  };
}

// Retain the text position rather than a wrapped line number across width changes.
// Weak keys keep this rendering-only cache out of navigation history and snapshots.
const reflow = new WeakMap<Scroll, { width: number; lines: string[]; anchor?: number }>();

function anchorReflow(scroll: Scroll, width: number, lines: string[], normalize?: (line: string) => string): void {
  const previous = reflow.get(scroll);
  let anchor = previous?.anchor;
  if (previous && previous.width !== width && scroll.offset !== "end") {
    const size = (line: string) => {
      const plain = stripAnsi(line);
      return (normalize ? normalize(plain) : plain).replace(/\s/g, "").length;
    };
    anchor ??= previous.lines.slice(0, scroll.offset).reduce((n, line) => n + size(line), 0);
    let count = 0;
    let index = 0;
    while (anchor > 0 && index < lines.length - 1 && count + size(lines[index] ?? "") <= anchor) {
      count += size(lines[index] ?? "");
      index++;
    }
    scroll.offset = index;
  }
  reflow.set(scroll, { width, lines, anchor: scroll.offset === "end" ? undefined : anchor });
}

/**
 * Exactly `rows` lines of `render`'s output, from where `scroll` is. When they don't all fit, the text narrows by two
 * columns for a scrollbar on the right: a thumb on a faint track, brighter while the area has focus.
 */
function scrollArea(
  render: (width: number) => string[],
  width: number,
  rows: number,
  scroll: Scroll,
  focused: boolean,
  normalize?: (line: string) => string,
): string[] {
  if (rows <= 0) {
    scroll.max = 0;
    return [];
  }
  const all = render(width);
  if (all.length <= rows) {
    anchorReflow(scroll, width, all, normalize);
    scroll.max = 0;
    return [...all, ...Array<string>(rows - all.length).fill("")];
  }
  // Design: the scrollbar only appears when the text overflows, and the text rewraps two columns narrower for it.
  if (width <= 2) {
    scroll.max = 0;
    return all.slice(0, rows);
  }
  const lines = render(width - 2);
  anchorReflow(scroll, width - 2, lines, normalize);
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

/** A border with `text` laid over it, two columns in from the start. */
function overlay(border: string, text: string): string {
  return theme.line(border.slice(0, 2)) + text + theme.line(border.slice(2 + visibleWidth(text)));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
