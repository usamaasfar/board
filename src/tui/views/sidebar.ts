import { pageNode, pagesUnder } from "../../pages.ts";
import { theme } from "../../theme.ts";
import type { Board, Room, Status } from "../../types.ts";
import { isSkill, managerOf, tasksOf } from "../data.ts";
import type { Column } from "../frame.ts";
import { inView } from "../frame.ts";
import { icons, invert, spinner, statusGlyph } from "../style.ts";
import { spread } from "../text.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  /** The Rooms header: every room, closed ones too. */
  | { kind: "rooms" }
  | { kind: "room"; room: Room }
  | { kind: "status"; status: Status }
  | { kind: "page"; path: string };

const GROUPS: Record<Exclude<Section["kind"], "rooms" | "room">, string> = {
  status: "Tasks",
  page: "Pages",
};

export function sections(board: Board): Section[] {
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
  ];
}

/**
 * Rooms, task statuses and top-level pages, each under a bold label.
 */
export function sidebarColumn(board: Board, all: Section[], selected: number, focused: boolean, width: number): Column {
  const top: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    const lines = top;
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
    const { name, count } = describe(board, section);
    // Design: every child starts in column 2. The room loader uses the existing left marker slot, not an extra indent.
    // The selected row is inverted only while the sidebar has focus.
    const marker =
      section.kind === "room" && count
        ? spinner()
        : section.kind === "room" && section.room.needsInput
          ? "?"
          : i === selected
            ? "›"
            : " ";
    const line = spread(`${marker} ${name}`, count, width);
    if (i === selected) selectedLine = lines.length;
    lines.push(i === selected && focused ? invert(line, width) : line);
  });
  return {
    width,
    fill: (_, rows) => inView(top, selectedLine, rows),
  };
}

/** A section's name with its icon, and its dim count on the right: blank when 0. */
function describe(board: Board, section: Exclude<Section, { kind: "rooms" }>): { name: string; count: string } {
  const count = (n: number) => (n ? theme.dim(String(n)) : "");
  // Design: anything but agents is white, or dim when empty. Every row is the same plain weight, never bold, so the
  // bold labels are the only headings.
  const label = (text: string, empty: boolean) => (empty ? theme.dim(text) : theme.text(text));
  switch (section.kind) {
    case "room": {
      const { room } = section;
      const people = [managerOf(room), ...board.sessions.filter((s) => s.room === room.id).map((s) => s.id)];
      const running = people.filter((id) => board.busy.includes(id)).length;
      return { name: label(`#${room.id} ${room.title}`, !running), count: count(running) };
    }
    case "status": {
      const n = tasksOf(board, section.status.name).length;
      return { name: `${statusGlyph(section.status.kind)} ${label(section.status.name, !n)}`, count: count(n) };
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
