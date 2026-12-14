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

/** Whether a sandbox runs, or when it goes if its room stays unused. */
const lifetime = (room: RoomView) =>
  room.sandbox === "running" ? theme.muted("running") : theme.dim(`removed ${until(room.removeAt ?? 0)}`);

/** Every sandbox: its dot and room, and whether it runs or when it goes. */
export function sandboxesList(rooms: RoomView[], selected: number, focused: boolean): Column {
  return listColumn(rooms, selected, focused, "No sandboxes", (room, width) =>
    spread(`${dot(room)} ${theme.text(`#${room.id} ${room.title}`)}`, lifetime(room), width),
  );
}

/** A row of the sandbox view: a file the room's work changed, or a folder or file in the clone. */
export type SandboxRow = { kind: "change"; change: FileChange } | FileEntry;

/** The rows at `dir`: the room's changes at the top level, then what the folder holds. */
export function sandboxRows(diff: Diff | undefined, dir: string, folder: SandboxPath | undefined): SandboxRow[] {
  const changes = dir ? [] : (diff?.files ?? []).map((change) => ({ kind: "change" as const, change }));
  return [...changes, ...(folder?.kind === "folder" ? folder.entries : [])];
}

const STATUS_COLORS: Record<string, (text: string) => string> = { A: theme.green, D: theme.red };

/**
 * A room's sandbox like a pull request's files: its changes against the commit it opened on, then its files, one
 * row each. A room without a sandbox has only its changes, on its branch: its clone is gone.
 */
export function sandboxList(
  room: RoomView,
  dir: string,
  rows: SandboxRow[],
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
      rows.forEach((row, i) => {
        if (i === 0 && row.kind === "change") lines.push(theme.muted("Changes"));
        if (row.kind !== "change" && rows[i - 1]?.kind !== "folder" && rows[i - 1]?.kind !== "file")
          lines.push(...(i ? [""] : []), theme.muted("Files"));
        if (i === selected) at = lines.length;
        const line = `${i === selected ? "›" : " "} ${rowText(row, width - 2)}`;
        lines.push(i === selected && focused ? invert(line, width) : line);
      });
      const removed = room.sandbox === "none";
      if (!rows.length) lines.push(theme.dim(removed ? "  No changes, and no sandbox." : "  Empty."));
      else if (removed && !dir) lines.push("", theme.dim(`  No sandbox: its work is on ${room.branch}.`));
      return [...head, ...inView(lines, at, height - head.length)];
    },
  };
}

function rowText(row: SandboxRow, width: number): string {
  if (row.kind === "change") {
    const { status, path, added, removed } = row.change;
    const color = STATUS_COLORS[status] ?? theme.muted;
    const counts = [added && theme.green(`+${added}`), removed && theme.red(`−${removed}`)].filter(Boolean).join(" ");
    return spread(`${color(status.padEnd(2))} ${theme.text(path)}`, counts, width);
  }
  if (row.kind === "folder") return spread(theme.text(`▸ ${row.name}/`), theme.dim(String(row.files)), width);
  return `  ${theme.text(row.name)}`;
}

/** A file in the sandbox: its changes as `git diff` shows them, colored, or its text. */
export function sandboxFile(
  room: RoomView,
  path: string,
  value: SandboxPath | string | undefined,
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, () => ({
    head: [`${theme.strong(`#${room.id}`)} ${theme.dim("› sandbox ›")} ${theme.text(path)}`, ""],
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
