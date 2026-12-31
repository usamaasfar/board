import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { FileChange, FileDiff } from "../../shared/sandbox.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { spread } from "../text.ts";
import { theme } from "../theme.ts";

/** A line of a diff, with its numbers in the old and new file, or a stretch of unchanged lines left out. */
type Row = { old?: number; new?: number; sign: " " | "+" | "-"; text: string } | { skipped: number };

/** What the selected changed file's diff pane shows: a fresh or revalidating patch, an error or a placeholder. */
export type ChangeDetailState = {
  file?: FileDiff;
  error?: string;
  starting: boolean;
  /** The old same-path patch text is still shown while a fresh revision is being read. */
  updating?: boolean;
  placeholder?: string;
};

/**
 * A changed file's diff, like a pull request's: old and new line numbers, then each line. Unchanged stretches between
 * the changes fold to `⋯ 84 unchanged lines`, or, `full`, show from the file's text.
 */
export function changeDetail(
  change: FileChange,
  state: ChangeDetailState,
  scroll: Scroll,
  focused: boolean,
  full: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => ({
    head: [patchHeader(change, width), ""],
    body: (w) => {
      if (state.error) return wrapTextOnWidth(state.error, w);
      if (!state.file) {
        const text = state.placeholder ?? (state.starting ? "Starting sandbox…" : "Loading…");
        if (state.updating) return [theme.dim("Updating…"), ...wrapTextOnWidth(text, w)];
        return wrapTextOnWidth(text, w);
      }
      const lines = state.file.patch.includes("\n@@")
        ? diffLines(state.file, full, w)
        : [theme.dim(binary(state.file.patch) ? "A binary file." : "No changes.")];
      return state.updating ? [theme.dim("Updating…"), ...lines] : lines;
    },
  }));
}

/**
 * Whether a hunkless patch is Git's binary one: an empty new file or a mode-only change has no hunks either, and isn't
 * binary.
 */
const binary = (patch: string) => /^(Binary files |GIT binary patch)/m.test(patch);

/** A file's name and its own counts, distinct from the shared room aggregate. */
function patchHeader(change: FileChange, width: number): string {
  return spread(theme.text(change.path), changeCounts(change), width);
}

function wrapTextOnWidth(text: string, width: number): string[] {
  return wrapTextWithAnsi(theme.dim(text), Math.max(1, width));
}

/** `+17 −4`: a changed file's lines added and removed. */
const changeCounts = ({ added, removed }: FileChange) =>
  [added && theme.green(`+${added}`), removed && theme.red(`−${removed}`)].filter(Boolean).join(" ");

function diffLines({ patch, text }: FileDiff, full: boolean, width: number): string[] {
  const rows = diffRows(patch, full ? text : undefined, text);
  const digits = Math.max(
    3,
    ...rows.map((row) => String("text" in row ? Math.max(row.old ?? 0, row.new ?? 0) : 0).length),
  );
  // `  3   3 +  `: two numbers, a space after each, the sign and two spaces.
  const gutter = digits * 2 + 5;
  // Design: a new or deleted file is all one color; only its signs are colored, so its text reads plainly.
  const whole = /^(new|deleted) file mode/m.test(patch);
  const number = (n: number | undefined) => (n === undefined ? "" : String(n)).padStart(digits);
  return rows.flatMap((row) => {
    if (!("text" in row))
      return [
        `${" ".repeat(gutter)}${theme.dim(`⋯ ${row.skipped} unchanged ${row.skipped === 1 ? "line" : "lines"}`)}`,
      ];
    const color = row.sign === "+" ? theme.green : row.sign === "-" ? theme.red : theme.muted;
    const paint = whole && row.sign !== " " ? theme.text : color;
    const [first = "", ...rest] = wrapTextWithAnsi(row.text.replace(/\t/g, "  "), Math.max(1, width - gutter));
    return [
      `${theme.dim(`${number(row.old)} ${number(row.new)}`)} ${color(row.sign)}  ${paint(first)}`,
      ...rest.map((line) => `${" ".repeat(gutter)}${paint(line)}`),
    ];
  });
}

/**
 * The patch's lines, numbered from its hunk headers, with the unchanged stretches between and after them: from `full`,
 * the file's text, when given; else folded. `text` says how many lines follow the last change.
 */
function diffRows(patch: string, full: string | undefined, text: string | undefined): Row[] {
  const lines = full?.split("\n") ?? [];
  const rows: Row[] = [];
  let old = 1;
  let now = 1;
  // Unchanged lines are the same in both files: they take the next number of each.
  const unchanged = (to: number) => {
    if (to <= now) return;
    if (full === undefined) rows.push({ skipped: to - now });
    else for (let n = now; n < to; n++) rows.push({ old: old + n - now, new: n, sign: " ", text: lines[n - 1] ?? "" });
  };
  let inHunk = false;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      // A side with no lines starts after the line it names.
      const start = Number(hunk[3]) + (hunk[4] === "0" ? 1 : 0);
      unchanged(start);
      old = Number(hunk[1]) + (hunk[2] === "0" ? 1 : 0);
      now = start;
    } else if (!inHunk) continue;
    else if (line.startsWith(" ")) rows.push({ old: old++, new: now++, sign: " ", text: line.slice(1) });
    else if (line.startsWith("-")) rows.push({ old: old++, sign: "-", text: line.slice(1) });
    else if (line.startsWith("+")) rows.push({ new: now++, sign: "+", text: line.slice(1) });
  }
  if (text !== undefined) unchanged(text.split("\n").length - (text.endsWith("\n") ? 1 : 0) + 1);
  return rows;
}
