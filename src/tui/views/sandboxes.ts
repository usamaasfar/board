import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { FileEntry, Sandbox, SandboxPath, Template } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import type { SandboxState } from "../data.ts";
import { type Column, type Scroll, scrollArea, scrollTop } from "../frame.ts";
import { author, invert, sandboxIcon } from "../style.ts";
import { ago, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/**
 * One template's sandboxes, running first, then stopped: the icon, the id, its sessions, then its age.
 * Design: the template is the sidebar row you came from, so rows don't repeat it. No group headers; the icon says
 * which (white `◧` running, dim `□` stopped; squares, so they never read as task statuses).
 */
export function sandboxList(
  sandboxes: Sandbox[],
  state: (sandbox: Sandbox) => SandboxState,
  selected: number,
  focused: boolean,
): Column {
  return listColumn(sandboxes, selected, focused, "No sandboxes", (sandbox, width) => {
    const { running, busy, sessions } = state(sandbox);
    const [first, ...more] = sessions;
    const who = first
      ? author(first.id) + (more.length ? theme.dim(` +${more.length}`) : "")
      : theme.dim("no sessions");
    const right = theme.dim(ago(sandbox.createdAt).padStart(3));
    return spread(`${sandboxIcon(running, busy)} ${rowText(sandbox.id.padEnd(6))}${who}`, right, width);
  });
}

/** Where you are in a sandbox's files: the folders below its clone, the selected entry, and an open file. */
export interface Explorer {
  folders: string[];
  /** The row you were on at each level, for `←`. */
  cameFrom: number[];
  item: number;
  open?: string;
  scroll: Scroll;
}

export const explorer = (): Explorer => ({ folders: [], cameFrom: [], item: 0, scroll: scrollTop() });

/** The path the explorer shows, in the clone: the open file, else the folder it's in. */
export const explorerPath = (ex: Explorer) => [...ex.folders, ...(ex.open ? [ex.open] : [])].join("/");

export interface SandboxDetail {
  sandbox?: Sandbox;
  template?: Template;
  state?: SandboxState;
  /** What the explorer's path holds, once it's read. */
  shown?: SandboxPath;
  unavailable: boolean;
  explorer: Explorer;
  focused: boolean;
}

/**
 * A simple file explorer, one folder at a time like pages: no tree, no diff. The header says where you are and who
 * works there; the body is the folder's entries, or an open file, read-only; the footer says whether the VM runs and
 * what the template gives it.
 */
export function sandboxDetail(detail: SandboxDetail): Column {
  const { sandbox, template, state, shown, unavailable, explorer: ex, focused } = detail;
  return {
    width: 0,
    fill: (width, rows) => {
      if (!sandbox || !state) return [];
      const head = [header(sandbox, state, ex, width), ""];
      const foot = ["", ...meta(sandbox, template, state, width)];
      const room = rows - head.length - foot.length;
      const body = (w: number) =>
        unavailable
          ? [theme.dim("Files disconnected. Reselect the sandbox to retry.")]
          : shown?.kind === "file"
            ? fileText(shown, w)
            : shown
              ? entries(shown.entries, ex.item, focused, w)
              : [theme.dim("Loading…")];
      // Design: in a folder the selection scrolls into view like a list; the scrollbar shows when it doesn't fit.
      const scroll = ex.open ? ex.scroll : { offset: Math.max(0, ex.item - room + 1), max: 0 };
      return [...head, ...scrollArea(body, width, room, scroll, focused), ...foot];
    },
  };
}

/**
 * `session.ts · sb-7 › src › auth` on the left, the sandbox's sessions in their colors on the right. At the top it's
 * `sb-7 · <branch>`. The path gives way from its start on narrow columns, like a page's.
 */
function header(sandbox: Sandbox, state: SandboxState, ex: Explorer, width: number): string {
  const title = ex.open ?? ex.folders.at(-1) ?? sandbox.id;
  const parents = ex.open
    ? [sandbox.id, ...ex.folders]
    : ex.folders.length
      ? [sandbox.id, ...ex.folders.slice(0, -1)]
      : [sandbox.branch];
  const right = state.sessions.map((session) => author(session.id)).join(theme.dim(" · "));
  const room = width - visibleWidth(title) - visibleWidth(right) - 5;
  let where = parents.join(" › ");
  for (let start = 1; visibleWidth(where) > room && start < parents.length; start++) {
    where = ["…", ...parents.slice(start)].join(" › ");
  }
  const left = visibleWidth(where) <= room ? `${theme.strong(title)} ${theme.dim(`· ${where}`)}` : theme.strong(title);
  return spread(left, right, width);
}

/** `› src/        14` for folders (files inside); `  package.json   1.4 KB  1h` for files. */
function entries(list: FileEntry[], selected: number, focused: boolean, width: number): string[] {
  if (!list.length) return [theme.dim("  Empty folder")];
  return list.map((entry, i) => {
    const right =
      entry.kind === "folder"
        ? theme.dim(String(entry.files))
        : theme.dim(`${formatSize(entry.size).padStart(7)}  ${ago(entry.modifiedAt).padStart(3)}`);
    const name = theme.text(entry.kind === "folder" ? `${entry.name}/` : entry.name);
    const line = `${i === selected ? "›" : " "} ${spread(name, right, width - 2)}`;
    return i === selected && focused ? invert(line, width) : line;
  });
}

const SKIPPED = { binary: "binary", link: "symbolic link", large: "too large to show" };

/**
 * A file's text with dim line numbers. Design: neutral, no syntax colors, long lines cut rather than wrapped, so
 * line numbers stay true. Binary, linked and very large files show one line instead.
 */
function fileText(file: Extract<SandboxPath, { kind: "file" }>, width: number): string[] {
  if (file.text === undefined) return [theme.dim(`${SKIPPED[file.skipped ?? "binary"]} · ${formatSize(file.size)}`)];
  const lines = file.text.replace(/\n$/, "").split("\n");
  const digits = String(lines.length).length;
  return lines.map((line, i) =>
    truncateToWidth(`${theme.dim(String(i + 1).padStart(digits))}  ${theme.muted(line)}`, width, "…"),
  );
}

/**
 * `running · up 2h  ·  web · node:24 · 2 cpu · 2 GiB`: the template comes before the machine, since the machine is
 * what the template gives. Split in two when narrow.
 */
function meta(sandbox: Sandbox, template: Template | undefined, state: SandboxState, width: number): string[] {
  const status = state.running ? theme.dim("running") : theme.dim("stopped");
  const age = `${status} ${theme.dim("· created")} ${theme.muted(ago(sandbox.createdAt))}`;
  const machine = template
    ? theme.dim(`· ${template.image} · ${template.cpus} cpu · ${formatSize(template.memory * 1024 * 1024)}`)
    : "";
  const what = `${theme.muted(sandbox.template)} ${machine}`.trimEnd();
  const line = `${age}${theme.dim("  ·  ")}${what}`;
  if (visibleWidth(line) <= width) return [line];
  return [truncateToWidth(age, width, "…"), truncateToWidth(what, width, "…")];
}

/** `96 B`, `1.4 KB`, `2.1 MB`, `4 GB`. */
function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  const digits = unit === 0 || Number.isInteger(size) ? 0 : 1;
  return `${size.toFixed(digits)} ${units[unit]}`;
}
