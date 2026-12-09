import type { Agent, Board, Channel, Status } from "../../contract/index.ts";
import { emphasis, theme } from "../../theme.ts";
import type { Column } from "../frame.ts";
import { highlight, spread } from "../text.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  | { kind: "status"; status: Status }
  | { kind: "channel"; channel: Channel }
  | { kind: "agent"; agent: Agent };

export function sections(board: Board): Section[] {
  return [
    ...board.statuses.map((status) => ({ kind: "status" as const, status })),
    ...board.channels.map((channel) => ({ kind: "channel" as const, channel })),
    ...board.agents.map((agent) => ({ kind: "agent" as const, agent })),
  ];
}

const GROUP_LABELS: Record<Section["kind"], string> = { status: "tasks", channel: "channels", agent: "agents" };

/** Task statuses, channels and agents, each group under a dim label and separated by a blank line. */
export function sidebarColumn(board: Board, sections: Section[], selected: number, focused: boolean): Column {
  const header = ({ kind }: Section, i: number): string[] => {
    if (sections[i - 1]?.kind === kind) return [];
    return [...(i > 0 ? [""] : []), theme.dim(GROUP_LABELS[kind])];
  };
  const headerLines = sections.slice(0, selected + 1).reduce((sum, section, i) => sum + header(section, i).length, 0);

  return {
    width: 24,
    scrollTo: selected + headerLines,
    render: (width) =>
      sections.flatMap((section, i) => {
        const [name, count] = label(board, section);
        const line = spread(
          emphasis(name, i === selected || count > 0),
          count > 0 ? theme.dim(String(count)) : "",
          width,
        );
        return [...header(section, i), i === selected && focused ? highlight(line, width) : line];
      }),
  };
}

/** A section's name and how many items it holds. */
function label(board: Board, section: Section): [string, number] {
  switch (section.kind) {
    case "status":
      return [section.status.name, board.tasks.filter((task) => task.status === section.status.name).length];
    case "channel":
      return [`#${section.channel.name}`, board.threads.filter((t) => t.channel === section.channel.name).length];
    case "agent":
      return [section.agent.name, board.sessions.filter((session) => session.agent === section.agent.name).length];
  }
}
