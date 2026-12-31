import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { RoomView } from "../../shared/overview.ts";
import type { ChangesSummary, Diff, FileEntry, SandboxPath } from "../../shared/sandbox.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import type { ListViewport } from "../list-viewport.ts";
import { invert } from "../style.ts";
import { spread, until } from "../text.ts";
import { theme } from "../theme.ts";
import { listColumn } from "./list.ts";
import { diffCounts, diffSummary, sandboxDot } from "./rooms.ts";

/** A sandbox's dot, as the room header shows it: blinking amber starting, red failed, green running, gray idle. */
const dot = (room: RoomView) => sandboxDot(room.sandbox);

/** Whether a sandbox runs, is starting, failed, or is idle, or when it goes now its room is closed. */
const lifetime = (room: RoomView) =>
  room.removeAt !== undefined
    ? theme.dim(`removed ${until(room.removeAt)}`)
    : room.sandbox === "running"
      ? theme.muted("running")
      : room.sandbox === "starting"
        ? theme.amber("starting")
        : room.sandbox === "failed"
          ? theme.red("failed")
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

/** The shared room identity and last successful aggregate, before the Changes list and patch. */
export function changesHeader(room: RoomView, summary: ChangesSummary | undefined, width: number): string[] {
  const title = theme.strong(`#${room.id} ${room.title}`);
  const left = `${title} ${theme.dim("› changes")}`;
  const right = summary ? diffSummary(summary) : "";
  if (visibleWidth(left) + (right ? visibleWidth(right) + 2 : 0) <= width) return [spread(left, right, width)];
  return [truncateToWidth(title, width, "…"), spread(theme.muted("Changes"), right, width)];
}

/**
 * The room's changes against the commit it opened on: one file a row, its path cut from the left
 * so its name shows.
 * Design: the sandbox opens on its files; `d` shows its changes like Tasks, this list in the middle and the selected
 * file's diff, with its counts, on the right.
 */
export function changesList(
  diff: Diff | undefined,
  selected: number,
  focused: boolean,
  placeholder = "No changes",
): Column {
  return listColumn(
    diff?.files ?? [],
    selected,
    focused,
    (width: number) => wrapTextWithAnsi(theme.dim(placeholder), Math.max(1, width - 2)).map((line) => `  ${line}`),
    ({ status, path, added, removed }, width) => {
      const counts = diffCounts({ added, removed });
      const room = Math.max(0, width - visibleWidth(counts) - 2);
      const prefix = ` ${(STATUS_COLORS[status] ?? theme.muted)(status.padEnd(2))} `;
      const fits = Math.max(0, room - visibleWidth(prefix));
      const shown =
        visibleWidth(path) <= fits ? path : fits <= 0 ? "" : `…${path.slice(Math.max(0, path.length - (fits - 1)))}`;
      return spread(`${prefix}${theme.text(shown)}`, counts, width);
    },
  );
}

/**
 * A folder of the room's sandbox, one row an entry: folders with how many files they hold, then files. Without
 * entries, why: loading, empty, or the reason the server gives it can't be read yet.
 */
export function sandboxList(
  room: RoomView,
  dir: string,
  folder: SandboxPath | undefined,
  error: string | undefined,
  starting: boolean,
  selected: number,
  focused: boolean,
  viewport: ListViewport,
): Column {
  const entries = folderEntries(folder);
  return {
    width: 0,
    fill: (width, height, registerWheel) => {
      const where = dir ? `sandbox › ${dir}` : "sandbox";
      const title = theme.strong(`#${room.id} ${room.title}`);
      const breadcrumb = theme.dim(`› ${where}`);
      const state = room.sandbox === "none" ? "" : `${dot(room)} ${lifetime(room)}`;
      const left = `${title} ${breadcrumb}`;
      const head =
        visibleWidth(left) + (state ? 2 + visibleWidth(state) : 0) <= width
          ? [spread(left, state, width), ""]
          : [truncateToWidth(title, width, "…"), spread(breadcrumb, state, width), ""];
      const lines: string[] = [];
      let at = 0;
      entries.forEach((entry, i) => {
        if (i === selected) at = lines.length;
        const line = `${i === selected ? "›" : " "} ${entryText(entry, width - 2)}`;
        lines.push(i === selected && focused ? invert(line, width) : line);
      });
      if (!entries.length) {
        lines.push(
          ...wrapTextWithAnsi(theme.dim(emptyFolder(folder, error, starting)), Math.max(1, width - 2)).map(
            (line) => `  ${line}`,
          ),
        );
      }
      registerWheel(0, height, viewport.wheel);
      return [...head, ...viewport.view(lines, at, height - head.length)];
    },
  };
}

function emptyFolder(folder: SandboxPath | undefined, error: string | undefined, starting: boolean): string {
  if (error) return error;
  if (folder === undefined) return starting ? "Starting sandbox…" : "Loading…";
  return folder.kind === "missing" ? folder.reason : "Empty.";
}

function entryText(row: FileEntry, width: number): string {
  if (row.kind === "folder") return spread(theme.text(`▸ ${row.name}/`), theme.dim(String(row.files)), width);
  return `  ${theme.text(row.name)}`;
}

/** A file in the sandbox: its text. */
export function sandboxFile(
  room: RoomView,
  path: string,
  value: SandboxPath | undefined,
  error: string | undefined,
  starting: boolean,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, () => ({
    head: [`${theme.strong(`#${room.id}`)} ${theme.dim("› sandbox ›")} ${theme.text(path)}`, ""],
    body: (w) => {
      if (error) return wrapTextWithAnsi(theme.dim(error), Math.max(1, w));
      if (value === undefined) return [theme.dim(starting ? "Starting sandbox…" : "Loading…")];
      if (value.kind === "missing") return wrapTextWithAnsi(theme.dim(value.reason), Math.max(1, w));
      if (value.kind !== "file") return [];
      if (value.text === undefined) return [theme.dim(`Not shown: a ${value.skipped} file.`)];
      return value.text.replace(/\t/g, "  ").split("\n").map(theme.muted);
    },
  }));
}
