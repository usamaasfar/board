import { pageNode, pagesUnder } from "../../pages.ts";
import { theme } from "../../theme.ts";
import type { Agent, Board, Room, Status } from "../../types.ts";
import { activeRooms, isSkill, roomBusy, sandboxState, sessionsOf, tasksOf } from "../data.ts";
import type { Column } from "../frame.ts";
import { inView } from "../frame.ts";
import { author, icons, invert, sandboxIcon, statusGlyph } from "../style.ts";
import { spread } from "../text.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  /** Every room (`all`), or one at work: its manager and sessions. */
  | { kind: "room"; room?: Room }
  | { kind: "status"; status: Status }
  | { kind: "agent"; agent: Agent }
  | { kind: "page"; path: string }
  | { kind: "sandbox" };

const GROUPS: Record<Exclude<Section["kind"], "sandbox">, string> = {
  room: "Rooms",
  status: "Tasks",
  agent: "Agents",
  page: "Pages",
};

export function sections(board: Board): Section[] {
  return [
    // Design: Rooms, Tasks, Agents, Pages, in this order: where the work is, what it is, who does it, what they know.
    // Under Rooms, `all` and then each room at work, like channels were. The sandbox is pinned to the bottom.
    { kind: "room" as const },
    ...activeRooms(board).map((room) => ({ kind: "room" as const, room })),
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    // Design: Agents are the hires managers run; a room's manager is the room itself, so it shows under Rooms.
    ...board.agents.filter((agent) => agent.name !== "manager").map((agent) => ({ kind: "agent" as const, agent })),
    ...pagesUnder(board.pages).map(({ path }) => ({ kind: "page" as const, path })),
    { kind: "sandbox" as const },
  ];
}

/**
 * Rooms, task statuses, agents and top-level pages, each group under a bold label, every child starting in the same
 * column; the sandbox pinned to the bottom edge. No spinners: `◆` marks a room or an agent at work, and the sandbox
 * square turns.
 */
export function sidebarColumn(board: Board, all: Section[], selected: number, focused: boolean, width: number): Column {
  const top: string[] = [];
  const bottom: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    // Design: the sandbox is one row, `Sandbox n/n`, pinned to the bottom under a faint rule, without a label.
    const lines = section.kind === "sandbox" ? bottom : top;
    if (section.kind !== "sandbox" && all[i - 1]?.kind !== section.kind) {
      // Design: one blank line between groups, none above the first; no rules or boxes around groups.
      if (lines.length) lines.push("");
      // Design: the label sits in the `›` column (column 0), so its children read as indented under it. Labels are
      // bold white with no count; totals already live in the bottom border.
      lines.push(theme.strong(GROUPS[section.kind]));
    }
    const { name, count } = describe(board, section);
    // Design: every child starts in the same column (2): icons are part of the name, never a separate gutter.
    // `›` marks the selection everywhere; the row is inverted only while the sidebar has focus.
    const line = spread(`${i === selected ? "›" : " "} ${name}`, count, width);
    if (i === selected && section.kind !== "sandbox") selectedLine = lines.length;
    lines.push(i === selected && focused ? invert(line, width) : line);
  });
  return {
    width,
    // The groups above scroll to keep the selection in view; the sandboxes group stays on the bottom edge.
    fill: (width, rows) => {
      const foot = bottom.length ? [theme.line("─".repeat(width)), ...bottom] : [];
      const room = Math.max(0, rows - foot.length);
      const shown = inView(top, selectedLine, room);
      return [...shown, ...Array<string>(room - shown.length).fill(""), ...foot];
    },
  };
}

/** A section's name with its icon, and its dim count on the right: blank when 0. */
function describe(board: Board, section: Section): { name: string; count: string } {
  const count = (n: number) => (n ? theme.dim(String(n)) : "");
  // Design: anything but agents is white, or dim when empty (`# all` with no rooms). Every row is the same plain
  // weight, never bold, so the bold labels are the only headings.
  const label = (text: string, empty: boolean) => (empty ? theme.dim(text) : theme.text(text));
  switch (section.kind) {
    case "room": {
      // Design: `# all` for every room; each room at work as `#3 title`, its count the sessions working in it.
      const { room } = section;
      if (!room) return { name: label("# all", !board.rooms.length), count: count(board.rooms.length) };
      const working = board.sessions.filter((s) => s.room === room.id && board.busy.includes(s.id)).length;
      const icon = roomBusy(board, room) ? icons.working : icons.resting;
      return {
        name: `${theme.text(icon)} ${theme.dim(`#${room.id}`)} ${theme.text(room.title)}`,
        count: count(working),
      };
    }
    case "agent": {
      // Design: `◆` while a session works, `◇` otherwise, the icon and the name in the agent's pastel.
      const { name } = section.agent;
      const own = sessionsOf(board, name);
      const icon = own.some((session) => board.busy.includes(session.id)) ? icons.working : icons.resting;
      return { name: author(name, `${icon} ${name}`), count: count(own.length) };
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
    case "sandbox": {
      // Design: `◧` (white) when any room's sandbox runs, turning while someone works in one; `□` (dim) otherwise.
      // On the right `1/2`, running out of all, so it reads without a legend.
      const own = board.rooms
        .filter((room) => board.sandboxes.some((sandbox) => sandbox.room === room.id))
        .map((room) => sandboxState(board, room));
      const running = own.filter((state) => state.running).length;
      const icon = sandboxIcon(
        running > 0,
        own.some((state) => state.running && state.busy),
      );
      return { name: `${icon} ${label("Sandbox", !own.length)}`, count: theme.dim(`${running}/${own.length}`) };
    }
  }
}
