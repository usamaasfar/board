/** The TUI's styling over the shared theme: status glyphs, agent and label colors, selection, markdown and the spinner. */
import {
  type MarkdownTheme,
  parseColor,
  stripTerminalSequences,
  styleText,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { Board, StatusKind } from "../contract/index.ts";
import { colorMode, paint, palette, theme } from "../theme.ts";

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
 * Design: every kind of thing has its own icon shape, used by nothing else: `#` channels, circles task statuses,
 * diamonds agents and sessions, `§` skill pages and `¶` the others, squares sandboxes. Amber stays with task statuses.
 */
export const icons = {
  /** An agent or session at work: filled, in the agent's pastel. */
  working: "◆",
  /** An agent or session at rest: outlined. */
  resting: "◇",
  /** Skill pages. */
  skill: "§",
  /** Every other page. Design: `¶` pairs with `§`, both typesetting marks, so skills read as special pages. */
  page: "¶",
  /** A sandbox whose VM runs: white. */
  running: "◧",
  /** A sandbox whose VM is stopped: dim. */
  stopped: "□",
};

/** The filled half flips between left and right. */
const TURNING = ["◧", "◨"];
const TURNING_INTERVAL_MS = 4 * SPINNER_INTERVAL_MS;

/**
 * A sandbox's icon: white `◧` while its VM runs, flipping to `◨` and back every 600 ms while a session in it works;
 * dim `□` while stopped.
 * Design: neutral, not amber: amber means a working task status, and the square's shape and motion already say
 * active, so a color would only repeat it.
 * Design: both glyphs come from the same Unicode block (Geometric Shapes), so the terminal draws them in one font
 * with the same size and baseline. `◧ ⬒ ◨ ⬓` was tried: `⬒ ⬓` come from another block, fall back to another font,
 * and the icon shook. The flip is slow on purpose; at the spinner's 150 ms it was too busy. Task statuses never move.
 */
export function sandboxIcon(running: boolean, busy: boolean): string {
  if (!running) return theme.dim(icons.stopped);
  if (!busy) return theme.text(icons.running);
  return theme.text(TURNING[Math.floor(Date.now() / TURNING_INTERVAL_MS) % TURNING.length] ?? icons.running);
}

/** Soft pastels, none near red or green, so a name never reads as a failure or a success. */
const PASTELS = [
  "okhsl(60 75% 80%)", // peach
  "okhsl(85 70% 82%)", // butter
  "okhsl(190 60% 80%)", // mint
  "okhsl(215 65% 80%)", // aqua
  "okhsl(245 65% 80%)", // sky
  "okhsl(275 55% 80%)", // periwinkle
  "okhsl(305 50% 80%)", // lavender
  "okhsl(340 55% 82%)", // pink
].map((color) => parseColor(color));

type NameColors = Map<string, (typeof PASTELS)[number]>;
let agentColors: NameColors = new Map();
let labelColors: NameColors = new Map();

/** Agents and task labels get pastels independently. */
export function colorNames({ agents, labels }: Pick<Board, "agents" | "labels">): void {
  agentColors = pastelsByName(agents);
  labelColors = pastelsByName(labels);
}

/** A name's hash picks a pastel; if taken, use the next free one in `board.yaml` order. */
function pastelsByName(names: { name: string }[]): NameColors {
  const colors: NameColors = new Map();
  const taken = new Set<number>();
  for (const { name } of names) {
    let slot = hash(name) % PASTELS.length;
    while (taken.has(slot) && taken.size < PASTELS.length) slot = (slot + 1) % PASTELS.length;
    taken.add(slot);
    const color = PASTELS[slot];
    if (color) colors.set(name, color);
  }
  return colors;
}

/** `text` in the color of `name`: an agent or one of its sessions in the agent's pastel, the manager in white. */
export function author(name: string, text = name, bold = false): string {
  const color = agentColors.get(name.replace(/-\d+$/, ""));
  if (color) return styleText(text, { fg: color, bold }, colorMode);
  return bold ? theme.strong(text) : theme.text(text);
}

/** A task label in its pastel, or dim if it has been removed from `board.yaml`. */
export function labelName(name: string): string {
  const color = labelColors.get(name);
  return color ? styleText(name, { fg: color }, colorMode) : theme.dim(name);
}

/** FNV-1a: small and stable across runs and machines. */
function hash(text: string): number {
  let h = 2166136261;
  for (const char of text) h = Math.imul(h ^ char.charCodeAt(0), 16777619);
  return h >>> 0;
}
