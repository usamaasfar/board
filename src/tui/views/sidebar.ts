import { visibleWidth } from "@earendil-works/pi-tui";
import type { BoardView, RoomView, SessionView } from "../../shared/overview.ts";
import { pageNode, pagesUnder } from "../../shared/pages.ts";
import type { Status } from "../../shared/tasks.ts";
import type { Column } from "../frame.ts";
import type { ListViewport } from "../list-viewport.ts";
import { icons, invert, spinner, statusGlyph } from "../style.ts";
import { duration, spread } from "../text.ts";
import { theme } from "../theme.ts";
import { isSkill } from "./pages.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  /** The Rooms header: every room, closed ones too. */
  | { kind: "rooms" }
  /** A worker from `board.yaml`, at the bottom: its sessions in open rooms. */
  | { kind: "worker"; name: string }
  /** Every sandbox, at the bottom. */
  | { kind: "sandboxes" }
  | { kind: "room"; room: RoomView }
  | { kind: "status"; status: Status }
  | { kind: "page"; path: string };

const GROUPS: Record<Exclude<Section["kind"], "rooms" | "room" | "sandboxes">, string> = {
  status: "Tasks",
  page: "Pages",
  worker: "Workers",
};

export function sections(board: BoardView): Section[] {
  return [
    // Design: Tasks, Pages, Rooms. New rooms don't push other groups down.
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    ...pagesUnder(board.pages).map(({ path }) => ({ kind: "page" as const, path })),
    { kind: "rooms" as const },
    // Every open room, newest first; closed ones leave the sidebar list.
    ...board.rooms
      .filter((room) => !room.closedAt)
      .toReversed()
      .map((room) => ({ kind: "room" as const, room })),
    ...board.workers.map((name) => ({ kind: "worker" as const, name })),
    { kind: "sandboxes" as const },
  ];
}

/** A session of a worker, in its room. */
export type WorkerSession = { room: RoomView; session: SessionView };

/**
 * The sessions of worker `name` in open rooms, newest first. Working ones aren't moved up: an open session keeps its
 * row while others start and stop.
 */
export const workerSessions = (board: BoardView, name: string): WorkerSession[] =>
  board.rooms
    .filter((room) => !room.closedAt)
    .toSorted((a, b) => b.id - a.id)
    .flatMap((room) =>
      room.sessions
        .filter((session) => session.key !== "manager" && session.worker === name)
        .toReversed()
        .map((session) => ({ room, session })),
    );

/** The rooms that have a sandbox: running ones first, then newest first. */
export const sandboxRooms = (board: BoardView) =>
  board.rooms
    .filter((room) => room.sandbox !== "none")
    .toSorted((a, b) => Number(b.sandbox === "running") - Number(a.sandbox === "running") || b.id - a.id);

/**
 * Rooms, task statuses and top-level pages, each under a bold label.
 */
export function sidebarColumn(
  board: BoardView,
  all: Section[],
  selected: number,
  focused: boolean,
  width: number,
  viewport: ListViewport,
): Column {
  const top: string[] = [];
  // Design: Workers and Sandboxes sit at the bottom, a glance at what runs.
  const bottom: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    const lines = section.kind === "worker" || section.kind === "sandboxes" ? bottom : top;
    // Sandboxes: how many run out of how many there are.
    if (section.kind === "sandboxes") {
      if (i === selected) selectedLine = top.length + 1 + bottom.length;
      const rooms = sandboxRooms(board);
      const running = rooms.filter((room) => room.sandbox === "running").length;
      const line = spread(theme.strong("Sandboxes"), theme.dim(`${running}/${rooms.length}`), width);
      lines.push(i === selected && focused ? invert(line, width) : line);
      return;
    }
    // Design: the Rooms header is itself a row, selectable like the rooms under it: it lists every room.
    if (section.kind === "rooms") {
      if (lines.length) lines.push("");
      const line = spread(theme.strong("Rooms"), "", width);
      if (i === selected) selectedLine = lines.length;
      lines.push(i === selected && focused ? invert(line, width) : line);
      return;
    }
    if (section.kind !== "room" && all[i - 1]?.kind !== section.kind) {
      // Design: one blank line between groups, none above the first; no rules or boxes around groups.
      if (lines.length) lines.push("");
      // Design: the label sits in the `›` column (column 0), so its children read as indented under it. Labels are
      // bold white with no count; totals already live in the bottom border.
      lines.push(theme.strong(GROUPS[section.kind]));
    }
    const { name, count, withDuration } = describe(board, section);
    // Design: every child starts in column 2. The room loader uses the existing left marker slot, not an extra indent.
    // The selected row is inverted only while the sidebar has focus.
    const marker = section.kind === "room" && count ? spinner() : i === selected ? "›" : " ";
    // Keep the title identifiable: drop the room's working duration before cutting into it; its count stays.
    const minTitle = Math.min(visibleWidth(name), 8);
    const right = withDuration && visibleWidth(withDuration) + 4 + minTitle <= width ? withDuration : count;
    const line = spread(`${marker} ${name}`, right, width);
    if (i === selected) selectedLine = lines === top ? lines.length : top.length + 1 + bottom.length;
    lines.push(i === selected && focused ? invert(line, width) : line);
  });
  return {
    width,
    fill: (_, rows, registerWheel) => {
      registerWheel(0, rows, viewport.wheel);
      if (rows <= bottom.length + 1) return viewport.view([...top, "", ...bottom], selectedLine, rows);
      const shown = viewport.view(top, selectedLine < top.length ? selectedLine : 0, rows - bottom.length - 1);
      return [...shown, ...Array<string>(rows - bottom.length - shown.length).fill(""), ...bottom];
    },
  };
}

/** A section's name with its icon, its dim count on the right: blank when 0, and a wider right side when there is room. */
function describe(
  board: BoardView,
  section: Exclude<Section, { kind: "rooms" | "sandboxes" }>,
): { name: string; count: string; withDuration?: string } {
  const count = (n: number) => (n ? theme.dim(String(n)) : "");
  // Design: anything but workers is white, or dim when empty. Every row is the same plain weight, never bold, so the
  // bold labels are the only headings.
  const label = (text: string, empty: boolean) => (empty ? theme.dim(text) : theme.text(text));
  switch (section.kind) {
    case "room": {
      const { room } = section;
      const running = room.sessions.filter((session) => session.working).length;
      const name = label(`#${room.id} ${room.title}`, !running);
      const since = room.workingSince;
      const withDuration =
        running && since !== undefined ? theme.dim(`${duration(Date.now() - since)}  ${running}`) : undefined;
      return { name, count: count(running), ...(withDuration !== undefined && { withDuration }) };
    }
    case "status": {
      const n = board.tasks.filter((task) => task.status === section.status.name).length;
      return { name: `${statusGlyph(section.status.kind)} ${label(section.status.name, !n)}`, count: count(n) };
    }
    case "worker": {
      // Design: `◆` while any of its sessions works, `◇` dim otherwise; the count is those working.
      const n = workerSessions(board, section.name).filter(({ session }) => session.working).length;
      const name = n ? theme.text(`${icons.working} ${section.name}`) : theme.dim(`${icons.resting} ${section.name}`);
      return { name, count: count(n) };
    }
    case "page": {
      // Design: page names are lowercase in the sidebar, like statuses, so the column reads as one list;
      // the page's own title keeps its case everywhere else. A top-level page is never dim: it has its own text.
      // The count is every page below, at any depth, not just the ones directly under it.
      const node = pageNode(board.pages, section.path);
      const icon = theme.dim(isSkill(node.path) ? icons.skill : icons.page);
      return { name: `${icon} ${theme.text(node.title.toLowerCase())}`, count: count(node.below) };
    }
  }
}
