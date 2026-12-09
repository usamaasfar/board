import type { Agent, Board, Channel, Status } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import { pageNode, pagesUnder, sessionsOf, tasksOf, threadsOf } from "../data.ts";
import type { Column } from "../frame.ts";
import { author, invert, spinner, statusGlyph } from "../style.ts";
import { spread } from "../text.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  | { kind: "channel"; channel: Channel }
  | { kind: "status"; status: Status }
  | { kind: "agent"; agent: Agent }
  | { kind: "sandboxes" }
  | { kind: "page"; path: string };

const GROUPS: Record<Section["kind"], string> = {
  channel: "Channels",
  status: "Tasks",
  agent: "Agents",
  sandboxes: "Sandboxes",
  page: "Pages",
};

export function sections(board: Board): Section[] {
  return [
    ...board.channels.map((channel) => ({ kind: "channel" as const, channel })),
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    ...board.agents.map((agent) => ({ kind: "agent" as const, agent })),
    { kind: "sandboxes" as const },
    ...pagesUnder(board.pages).map(({ path }) => ({ kind: "page" as const, path })),
  ];
}

/**
 * Channels, task statuses, agents, sandboxes and top-level pages, each group under a bold label, every child starting
 * in the same column. A spinner on the right marks what's busy.
 */
export function sidebarColumn(board: Board, all: Section[], selected: number, focused: boolean): Column {
  // Design: 24 fits `# releases` or `◐ in progress` plus a spinner and a two-digit count; wider steals from the detail.
  const width = 24;
  const lines: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    if (all[i - 1]?.kind !== section.kind) {
      // Design: one blank line between groups, none above the first; no rules or boxes around groups.
      if (i > 0) lines.push("");
      // Design: the label sits in the `›` column (column 0), so its children read as indented under it. Labels are
      // bold white with no count; totals already live in the bottom border.
      lines.push(theme.strong(GROUPS[section.kind]));
    }
    const { label, count, busy } = describe(board, section);
    // Design: agents in their pastel; anything else white, or dim when empty (`# general` with no threads). Every row
    // is the same plain weight, never bold, so the bold labels are the only headings.
    // A top-level page is never empty, even without pages under it: it has its own text.
    const empty = section.kind === "sandboxes" ? !board.sandboxes.length : !count && section.kind !== "page";
    const name =
      section.kind === "agent" ? author(section.agent.name, label) : empty ? theme.dim(label) : theme.text(label);
    // Design: every child starts in the same column (2). A status glyph is part of the name, like `#` for channels,
    // never a separate gutter, so agents and pages don't get an empty slot before them. The spinner for what's busy
    // sits on the right, before the count, never on the left, for the same reason. A count of 0 is left blank.
    const glyph = section.kind === "status" ? `${statusGlyph(section.status.kind)} ` : "";
    const right = [busy ? spinner() : "", count ? theme.dim(String(count)) : ""].filter(Boolean).join(" ");
    const line = spread(`${i === selected ? "›" : " "} ${glyph}${name}`, right, width);
    // Design: `›` marks the selection everywhere; the row is inverted only while the sidebar has focus.
    if (i === selected) selectedLine = lines.length;
    lines.push(i === selected && focused ? invert(line, width) : line);
  });
  return { width, scrollTo: selectedLine, render: () => lines };
}

/** A section's label, how many items it holds, and whether any of them is busy. */
function describe(board: Board, section: Section): { label: string; count: number; busy: boolean } {
  const busy = new Set(board.busy);
  switch (section.kind) {
    case "channel": {
      const threads = threadsOf(board, section.channel.name);
      const working = threads.some((thread) => thread.subscribers.some((session) => busy.has(session)));
      return { label: `# ${section.channel.name}`, count: threads.length, busy: working };
    }
    case "status":
      return { label: section.status.name, count: tasksOf(board, section.status.name).length, busy: false };
    case "agent": {
      const own = sessionsOf(board, section.agent.name);
      return { label: section.agent.name, count: own.length, busy: own.some((session) => busy.has(session.id)) };
    }
    case "sandboxes": {
      // One row for all sandboxes, a placeholder until the user's design; the count is how many VMs run.
      const working = board.sessions.some((session) => session.sandbox && busy.has(session.id));
      const label = board.sandboxes.length === 1 ? "1 sandbox" : `${board.sandboxes.length} sandboxes`;
      return { label, count: board.runningSandboxes.length, busy: working };
    }
    case "page": {
      // Design: the count is every page below, at any depth, not just direct children.
      const node = pageNode(board.pages, section.path);
      return { label: node.title, count: node.below, busy: false };
    }
  }
}
