import type { RoomView } from "../../shared/overview.ts";
import type { Diff, FileChange, FileEntry, SandboxPath } from "../../shared/sandbox.ts";
import { type Column, detailColumn, inView, type Scroll } from "../frame.ts";
import { invert } from "../style.ts";
import { spread, until } from "../text.ts";
import { theme } from "../theme.ts";
import { listColumn } from "./list.ts";
import { diffSummary } from "./rooms.ts";

/** A sandbox's dot: green while its VM runs, gray otherwise. */
const dot = (room: RoomView) => (room.sandbox === "running" ? theme.green("●") : theme.dim("●"));

/** Whether a sandbox runs, or is idle, or when it goes now its room is closed. */
const lifetime = (room: RoomView) =>
  room.removeAt !== undefined
    ? theme.dim(`removed ${until(room.removeAt)}`)
    : room.sandbox === "running"
      ? theme.muted("running")
      : theme.dim("idle");

/** Every sandbox: its dot and room, and whether it runs or when it goes. */
export function sandboxesList(rooms: RoomView[], selected: number, focused: boolean): Column {
  return listColumn(rooms, selected, focused, "No sandboxes", (room, width) =>
    spread(`${dot(room)} ${theme.text(`#${room.id} ${room.title}`)}`, lifetime(room), width),
  );
}

/** What a followed sandbox folder holds; nothing while it's loading or isn't a folder. */
export const folderEntries = (value: SandboxPath | string | undefined): FileEntry[] =>
  typeof value === "object" && value.kind === "folder" ? value.entries : [];

const STATUS_COLORS: Record<string, (text: string) => string> = { A: theme.green, D: theme.red };

/**
 * The room's changes against the commit it opened on, under their total: one file a row, its path cut from the left
 * so its name shows.
 * Design: the sandbox opens on its files; `d` shows its changes like Tasks, this list in the middle and the selected
 * file's diff, with its counts, on the right.
 */
export function changesList(diff: Diff | undefined, selected: number, focused: boolean): Column {
  return listColumn(
    diff?.files ?? [],
    selected,
    focused,
    "No changes",
    ({ status, path }, width) => {
      const fits = width - 3;
      const shown = path.length <= fits ? path : `…${path.slice(path.length - fits + 1)}`;
      return `${(STATUS_COLORS[status] ?? theme.muted)(status.padEnd(2))} ${theme.text(shown)}`;
    },
    (width) => spread(theme.muted("Changes"), diff ? diffSummary(diff) : "", width),
  );
}

/** `+17 −4`: a changed file's lines added and removed. */
const counts = ({ added, removed }: FileChange) =>
  [added && theme.green(`+${added}`), removed && theme.red(`−${removed}`)].filter(Boolean).join(" ");

/** A folder of the room's sandbox, one row an entry: folders with how many files they hold, then files. */
export function sandboxList(
  room: RoomView,
  dir: string,
  entries: FileEntry[],
  selected: number,
  focused: boolean,
): Column {
  return {
    width: 0,
    fill: (width, height) => {
      const where = dir ? `sandbox › ${dir}` : "sandbox";
      const head = [
        spread(
          `${theme.strong(`#${room.id} ${room.title}`)} ${theme.dim(`› ${where}`)}`,
          [
            ...(room.sandbox === "none" ? [] : [`${dot(room)} ${lifetime(room)}`]),
            ...(room.diff ? [diffSummary(room.diff)] : []),
          ].join("   "),
          width,
        ),
        "",
      ];
      const lines: string[] = [];
      let at = 0;
      entries.forEach((entry, i) => {
        if (i === selected) at = lines.length;
        const line = `${i === selected ? "›" : " "} ${entryText(entry, width - 2)}`;
        lines.push(i === selected && focused ? invert(line, width) : line);
      });
      if (!entries.length) lines.push(theme.dim(room.sandbox === "none" ? "  No sandbox." : "  Empty."));
      return [...head, ...inView(lines, at, height - head.length)];
    },
  };
}

function entryText(row: FileEntry, width: number): string {
  if (row.kind === "folder") return spread(theme.text(`▸ ${row.name}/`), theme.dim(String(row.files)), width);
  return `  ${theme.text(row.name)}`;
}

/** A file in the sandbox: its changes as `git diff` shows them, colored, with their counts, or its text. */
export function sandboxFile(
  room: RoomView,
  path: string,
  value: SandboxPath | string | undefined,
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
  change?: FileChange,
): Column {
  return detailColumn(scroll, focused, (width) => ({
    head: [
      spread(
        `${theme.strong(`#${room.id}`)} ${theme.dim(change ? "› changes ›" : "› sandbox ›")} ${theme.text(path)}`,
        change ? counts(change) : "",
        width,
      ),
      "",
    ],
    body: () => {
      if (unavailable) return [theme.dim("Not available. Press ← and open it again.")];
      if (value === undefined) return [theme.dim("Loading…")];
      if (typeof value === "string") return patchLines(value);
      if (value.kind === "missing") return [theme.dim(value.reason)];
      if (value.kind !== "file") return [];
      if (value.text === undefined) return [theme.dim(`Not shown: a ${value.skipped} file.`)];
      return value.text.replace(/\t/g, "  ").split("\n").map(theme.muted);
    },
  }));
}

/** A patch from its first hunk: additions green, removals red, hunk headers dim. */
function patchLines(patch: string): string[] {
  const lines = patch.replace(/\t/g, "  ").split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  if (start < 0) return [theme.dim(patch.trim() ? "A binary file." : "No changes.")];
  return lines.slice(start).map((line) => {
    if (line.startsWith("@@")) return theme.dim(line);
    if (line.startsWith("+")) return theme.green(line);
    if (line.startsWith("-")) return theme.red(line);
    return theme.muted(line);
  });
}
