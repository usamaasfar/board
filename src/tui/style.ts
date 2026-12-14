/** The TUI's styling over the shared theme: status glyphs, selection, markdown and the spinner. */
import { type MarkdownTheme, stripTerminalSequences, styleText, truncateToWidth } from "@earendil-works/pi-tui";
import type { StatusKind } from "../shared/tasks.ts";
import { colorMode, paint, palette, theme } from "./theme.ts";

/** A glyph and a color per status kind. Only the glyph is colored; the status name stays neutral. */
const STATUS_GLYPHS: Record<StatusKind, [string, (text: string) => string]> = {
  backlog: ["○", theme.dim],
  todo: ["◌", theme.muted],
  working: ["◐", theme.amber],
  completed: ["●", theme.green],
  canceled: ["⊘", theme.dim],
};

export function statusGlyph(kind: StatusKind): string {
  const [glyph, color] = STATUS_GLYPHS[kind];
  return color(glyph);
}

/**
 * The selected row in the focused column: inverted, without colors that would make it hard to read.
 * Design: only the focused column inverts; an unfocused column shows its selection with `›` alone.
 */
export function invert(line: string, width: number): string {
  return styleText(truncateToWidth(stripTerminalSequences(line), width, "…", true), { inverse: true }, colorMode);
}

/** The opening code of `theme.muted`, to resume gray text after an inline color ends. */
export const MUTED_OPEN = theme.muted("\0").split("\0")[0] ?? "";

export const markdownTheme: MarkdownTheme = {
  heading: theme.strong,
  link: paint({ underline: true }),
  linkUrl: theme.dim,
  code: theme.strong,
  codeBlock: theme.muted,
  codeBlockBorder: theme.dim,
  quote: paint({ fg: palette.dim, italic: true }),
  quoteBorder: theme.dim,
  hr: theme.dim,
  listBullet: theme.dim,
  bold: theme.strong,
  italic: paint({ italic: true }),
  strikethrough: paint({ strikethrough: true }),
  underline: paint({ underline: true }),
};

/** Thread messages: muted text with inline code in plain white, so code stands out without shouting. */
export const messageTheme: MarkdownTheme = { ...markdownTheme, code: theme.text };

export const textStyles = {
  answer: { color: theme.text },
  thinking: { color: theme.dim, italic: true },
  message: { color: theme.muted },
};

const SPINNER = ["|", "/", "-", "\\"];
export const SPINNER_INTERVAL_MS = 150;

/**
 * The current frame, from the clock, so every spinner on screen turns in step.
 * Design: ASCII `|/-\`, not braille dots, as in factory's dashboard; gray, never colored.
 */
export function spinner(): string {
  return theme.muted(SPINNER[Math.floor(Date.now() / SPINNER_INTERVAL_MS) % SPINNER.length] ?? "|");
}

/**
 * Design: every kind of thing has its own icon shape, used by nothing else: `#` rooms, circles task statuses,
 * diamonds workers and sessions, `§` skill pages and `¶` the others. Amber stays with task statuses.
 */
export const icons = {
  /** A worker or session at work: filled. */
  working: "◆",
  /** A worker or session at rest: outlined. */
  resting: "◇",
  /** Skill pages. */
  skill: "§",
  /** Every other page. Design: `¶` pairs with `§`, both typesetting marks, so skills read as special pages. */
  page: "¶",
};
