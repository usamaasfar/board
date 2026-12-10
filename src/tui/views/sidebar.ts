import type { Agent, Board, Channel, Status, Template } from "../../contract/index.ts";
import { pageNode, pagesUnder } from "../../pages.ts";
import { theme } from "../../theme.ts";
import { isSkill, sandboxesOf, sandboxState, sessionsOf, tasksOf, threadsOf } from "../data.ts";
import type { Column } from "../frame.ts";
import { inView } from "../frame.ts";
import { author, icons, invert, sandboxIcon, statusGlyph } from "../style.ts";
import { spread } from "../text.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  | { kind: "agent"; agent: Agent }
  | { kind: "status"; status: Status }
  | { kind: "channel"; channel: Channel }
  | { kind: "page"; path: string }
  | { kind: "template"; template: Template };

const GROUPS: Record<Section["kind"], string> = {
  agent: "Agents",
  status: "Tasks",
  channel: "Channels",
  page: "Pages",
  template: "Sandboxes",
};

/** Design: 30 leaves room for longer names (`◧ python-env  1/2`, `¶ engineering`); wider steals from the detail. */
const WIDTH = 30;

export function sections(board: Board): Section[] {
  return [
    // Design: agents first (the board is for watching them work), then what they work on, where they talk, and what
    // they know. Sandboxes are pinned to the bottom.
    ...board.agents.map((agent) => ({ kind: "agent" as const, agent })),
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    ...board.channels.map((channel) => ({ kind: "channel" as const, channel })),
    ...pagesUnder(board.pages).map(({ path }) => ({ kind: "page" as const, path })),
    ...board.templates.map((template) => ({ kind: "template" as const, template })),
  ];
}

/**
 * Agents, task statuses, channels and top-level pages, each group under a bold label, every child starting in the
 * same column; sandbox templates pinned to the bottom edge. No spinners: `◆` marks an agent with a working session,
 * and the sandbox squares turn.
 */
export function sidebarColumn(board: Board, all: Section[], selected: number, focused: boolean): Column {
  const top: string[] = [];
  const bottom: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    // Design: Sandboxes is a group like the others, one row per template, pinned to the bottom under a faint rule.
    const lines = section.kind === "template" ? bottom : top;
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
    if (i === selected && section.kind !== "template") selectedLine = lines.length;
    lines.push(i === selected && focused ? invert(line, WIDTH) : line);
  });
  return {
    width: WIDTH,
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
  // Design: anything but agents is white, or dim when empty (`# general` with no threads). Every row is the same
  // plain weight, never bold, so the bold labels are the only headings.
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
    case "channel": {
      const n = threadsOf(board, section.channel.name).length;
      return { name: label(`# ${section.channel.name}`, !n), count: count(n) };
    }
    case "page": {
      // Design: page names are lowercase in the sidebar, like statuses and channels, so the column reads as one list;
      // the page's own title keeps its case everywhere else. A top-level page is never dim: it has its own text.
      // The count is every page below, at any depth, not just the ones directly under it.
      const node = pageNode(board.pages, section.path);
      const icon = theme.dim(isSkill(node.path) ? icons.skill : icons.page);
      return { name: `${icon} ${theme.text(node.title.toLowerCase())}`, count: count(node.below) };
    }
    case "template": {
      // Design: `◧` (white) when any sandbox from the template runs, turning while a session works in one; `□` (dim)
      // otherwise. On the right `1/2`, running out of all, so it reads without a legend; `0` for a template with
      // none, which stays listed (templates come from board.yaml), its name dim.
      const own = sandboxesOf(board, section.template.name).map((sandbox) => sandboxState(board, sandbox));
      const running = own.filter((state) => state.running).length;
      const icon = sandboxIcon(
        running > 0,
        own.some((state) => state.busy),
      );
      const name = `${icon} ${label(section.template.name, !own.length)}`;
      return { name, count: theme.dim(own.length ? `${running}/${own.length}` : "0") };
    }
  }
}
