import type { Agent, Board, Channel, Status } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import type { Column } from "../frame.ts";
import { author, invert, spinner, statusGlyph } from "../style.ts";
import { spread } from "../text.ts";
import { topLevel } from "./pages.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  | { kind: "channel"; channel: Channel }
  | { kind: "status"; status: Status }
  | { kind: "agent"; agent: Agent }
  | { kind: "page"; path: string };

const GROUPS: Record<Section["kind"], string> = {
  channel: "Channels",
  status: "Tasks",
  agent: "Agents",
  page: "Pages",
};

export function sections(board: Board): Section[] {
  return [
    ...board.channels.map((channel) => ({ kind: "channel" as const, channel })),
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    ...board.agents.map((agent) => ({ kind: "agent" as const, agent })),
    ...topLevel(board.pages).map((path) => ({ kind: "page" as const, path })),
  ];
}

/** Channels, task statuses, agents and top-level pages, each group under a bold label. A spinner marks an agent at work. */
export function sidebarColumn(board: Board, all: Section[], selected: number, focused: boolean): Column {
  const width = 24;
  const lines: string[] = [];
  let selectedLine = 0;
  all.forEach((section, i) => {
    if (all[i - 1]?.kind !== section.kind) {
      if (i > 0) lines.push("");
      lines.push(` ${theme.strong(GROUPS[section.kind])}`);
    }
    const { label, mark, count } = describe(board, section);
    const line = spread(`${i === selected ? "›" : " "} ${mark} ${label}`, count ? theme.dim(String(count)) : "", width);
    if (i === selected) selectedLine = lines.length;
    lines.push(i === selected && focused ? invert(line, width) : line);
  });
  return { width, scrollTo: selectedLine, render: () => lines };
}

/** A section's label, the mark before it, and how many items it holds. */
function describe(board: Board, section: Section): { label: string; mark: string; count: number } {
  switch (section.kind) {
    case "channel": {
      const count = board.threads.filter((thread) => thread.channel === section.channel.name).length;
      const label = `# ${section.channel.name}`;
      return { label: count ? theme.text(label) : theme.dim(label), mark: " ", count };
    }
    case "status": {
      const count = board.tasks.filter((task) => task.status === section.status.name).length;
      const label = count ? theme.text(section.status.name) : theme.dim(section.status.name);
      return { label, mark: statusGlyph(section.status.kind), count };
    }
    case "agent": {
      const own = board.sessions.filter((session) => session.agent === section.agent.name);
      const busy = own.some((session) => board.busy.includes(session.id));
      return { label: author(section.agent.name), mark: busy ? spinner() : " ", count: own.length };
    }
    case "page": {
      const { path } = section;
      const own = board.pages.filter((page) => page.path === path || page.path.startsWith(`${path}/`));
      return { label: theme.text(path), mark: " ", count: own.length };
    }
  }
}
