import type { Board, Channel, Session, TaskStatus, Worker } from "../../contract/index.ts";
import type { Column } from "../frame.ts";
import { highlight, spread } from "../text.ts";
import { emphasis, statusIcon, theme } from "../theme.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
  | { kind: "channel"; channel: Channel }
  | { kind: "tasks"; status: TaskStatus; count: number }
  | { kind: "worker"; worker: Worker; running: number };

/** In sidebar order. The last two appear only when they have tasks. */
const TASK_STATUSES: TaskStatus[] = ["running", "waiting", "open", "done", "failed", "cancelled"];
const SHOWN_WHEN_EMPTY = new Set<TaskStatus>(["running", "waiting", "open", "done"]);

/** A worker's sessions that haven't ended. */
export function activeSessions(board: Board, worker: string): Session[] {
  return board.sessions.filter((session) => session.worker === worker && session.endedAt === undefined);
}

export function sections(board: Board): Section[] {
  const taskGroups = TASK_STATUSES.map((status) => ({
    kind: "tasks" as const,
    status,
    count: board.tasks.filter((task) => task.status === status).length,
  })).filter((group) => group.count > 0 || SHOWN_WHEN_EMPTY.has(group.status));

  return [
    ...board.channels.map((channel) => ({ kind: "channel" as const, channel })),
    ...taskGroups,
    ...board.workers.map((worker) => ({
      kind: "worker" as const,
      worker,
      running: activeSessions(board, worker.name).length,
    })),
  ];
}

const GROUP_LABELS: Record<Section["kind"], string> = { channel: "channels", tasks: "tasks", worker: "workers" };

/** Channels, task groups and workers, each under a dim label and separated by a blank line. */
export function sidebarColumn(sections: Section[], selected: number, focused: boolean): Column {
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
        const line = spread(...label(section, i === selected), width);
        return [...header(section, i), i === selected && focused ? highlight(line, width) : line];
      }),
  };
}

function label(section: Section, selected: boolean): [string, string] {
  switch (section.kind) {
    case "channel":
      return [`${theme.dim("#")} ${emphasis(section.channel.name, selected)}`, ""];
    case "tasks":
      return [`${statusIcon(section.status)} ${emphasis(section.status, selected)}`, theme.dim(String(section.count))];
    case "worker": {
      const { worker, running } = section;
      return [emphasis(worker.name, selected || running > 0), running > 0 ? theme.dim(`×${running}`) : ""];
    }
  }
}
