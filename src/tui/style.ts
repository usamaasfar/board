/** The TUI's styling over the shared theme: status glyphs, author colors, selection, markdown and the spinner. */
import {
  type MarkdownTheme,
  parseColor,
  stripTerminalSequences,
  styleText,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { colorMode, paint, palette, theme } from "../theme.ts";
import type { StatusKind } from "../types.ts";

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

/** The selected row in the focused column: inverted, without colors that would make it hard to read. */
export function invert(line: string, width: number): string {
  return styleText(truncateToWidth(stripTerminalSequences(line), width, "…", true), { inverse: true }, colorMode);
}

/** `left` with `right` at the end of the line; the left gives way when they don't both fit. */
export function spread(left: string, right: string, width: number): string {
  if (!right) return truncateToWidth(left, width, "…");
  const room = Math.max(0, width - visibleWidth(right) - 2);
  return truncateToWidth(`${truncateToWidth(left, room, "…", true)}  ${right}`, width);
}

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

const SPINNER = ["|", "/", "-", "\\"];
export const SPINNER_INTERVAL_MS = 150;

/** The current frame, from the clock, so every spinner on screen turns in step. */
export function spinner(): string {
  return theme.muted(SPINNER[Math.floor(Date.now() / SPINNER_INTERVAL_MS) % SPINNER.length] ?? "|");
}

/** Soft pastels, none near red or green, so a name never reads as a failure or a success. */
const PASTELS = [
  "okhsl(60 75% 80%)",
  "okhsl(85 70% 82%)",
  "okhsl(190 60% 80%)",
  "okhsl(215 65% 80%)",
  "okhsl(245 65% 80%)",
  "okhsl(275 55% 80%)",
  "okhsl(305 50% 80%)",
  "okhsl(340 55% 82%)",
].map((color) => parseColor(color));

/** `text` in the color of `name`'s agent (`engineer-2` is `engineer`); the user and the manager in white. */
export function author(name: string, text = name): string {
  if (name === "user" || name === "manager") return theme.strong(text);
  const agent = name.replace(/-\d+$/, "");
  let hash = 2166136261;
  for (const char of agent) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const color = PASTELS[(hash >>> 0) % PASTELS.length];
  return styleText(text, { fg: color, bold: true }, colorMode);
}
