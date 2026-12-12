import { MANAGER } from "../../config.ts";
import type { Agent, Board, Status } from "../../contract/index.ts";
import { pageNode, pagesUnder } from "../../pages.ts";
import { theme } from "../../theme.ts";
import { isSkill, sessionsOf, tasksOf } from "../data.ts";
import type { Column } from "../frame.ts";
import { inView } from "../frame.ts";
import { author, icons, invert, statusGlyph } from "../style.ts";
import { spread } from "../text.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  | { kind: "agent"; agent: Agent }
  | { kind: "status"; status: Status }
  | { kind: "page"; path: string };

const GROUPS: Record<Section["kind"], string> = { agent: "Agents", status: "Tasks", page: "Pages" };

/** Design: 30 leaves room for longer names (`¶ engineering`); wider steals from the detail. */
const WIDTH = 30;

export function sections(board: Board): Section[] {
  return [
    // Design: agents first (the board is for watching them work), then what they work on, and what they know.
    // Sandboxes are one line at the bottom (`Sandboxes 2/4`), not a group: each is a session on the right.
    // Design: the manager isn't listed: you talk to it in your sessions; Agents are the ones it brings in.
    ...board.agents.filter((agent) => agent.name !== MANAGER).map((agent) => ({ kind: "agent" as const, agent })),
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    ...pagesUnder(board.pages).map(({ path }) => ({ kind: "page" as const, path })),
  ];
}

/**
 * Agents, task statuses and top-level pages, each group under a bold label, every child starting in the same column;
 * how many sandboxes run on the bottom line. No spinners: `◆` marks an agent with a working session.
 */
export function sidebarColumn(board: Board, all: Section[], selected: number, focused: boolean): Column {
  const lines: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    if (all[i - 1]?.kind !== section.kind) {
      // Design: one blank line between groups, none above the first; no rules or boxes around groups.
      if (lines.length) lines.push("");
      // Design: the label sits in the `›` column (column 0), so its children read as indented under it. Labels are
      // bold white with no count; totals already live in the bottom border.
      lines.push(theme.strong(GROUPS[section.kind]));
    }
    const { name, count } = describe(board, section);
    // Design: every child starts in the same column (2): icons are part of the name, never a separate gutter.
    // `›` marks the selection everywhere; the row is inverted only while the sidebar has focus.
    const line = spread(`${i === selected ? "›" : " "} ${name}`, count, WIDTH);
    if (i === selected) selectedLine = lines.length;
    lines.push(i === selected && focused ? invert(line, WIDTH) : line);
  });
  return {
    width: WIDTH,
    // The groups scroll to keep the selection in view; the sandboxes line stays on the bottom edge, no rule above.
    fill: (width, rows) => {
      const running = board.sandboxes.filter((sandbox) => board.runningSandboxes.includes(sandbox.id)).length;
      const foot = spread(theme.strong("Sandboxes"), theme.dim(`${running}/${board.sandboxes.length}`), width);
      const room = Math.max(0, rows - 1);
      const shown = inView(lines, selectedLine, room);
      return [...shown, ...Array<string>(room - shown.length).fill(""), foot];
    },
  };
}

/** A section's name with its icon, and its dim count on the right: blank when 0. */
function describe(board: Board, section: Section): { name: string; count: string } {
  const count = (n: number) => (n ? theme.dim(String(n)) : "");
  // Design: anything but agents is white, or dim when empty (a status with no tasks). Every row is the same plain
  // weight, never bold, so the bold labels are the only headings.
  const label = (text: string, empty: boolean) => (empty ? theme.dim(text) : theme.text(text));
  switch (section.kind) {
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
  }
}
