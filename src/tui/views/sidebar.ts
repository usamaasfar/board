import type { Board, Channel, TaskStatus, Worker } from "../../board/types.ts";
import type { Column } from "../frame.ts";
import { highlight, spread } from "../text.ts";
import { emphasis, statusIcon, theme } from "../theme.ts";

/** One sidebar entry, and what opens when it's selected. */
export type Section =
	| { kind: "channel"; channel: Channel }
	| { kind: "tasks"; status: TaskStatus; count: number }
	| { kind: "worker"; worker: Worker; running: number };

const TASK_STATUSES: TaskStatus[] = ["running", "waiting", "open", "done", "failed"];

export function sections(board: Board): Section[] {
	const taskGroups = TASK_STATUSES.map((status) => ({
		kind: "tasks" as const,
		status,
		count: board.tasks.filter((task) => task.status === status).length,
	})).filter((group) => group.status !== "failed" || group.count > 0);

	return [
		...board.channels.map((channel) => ({ kind: "channel" as const, channel })),
		...taskGroups,
		...board.workers.map((worker) => ({
			kind: "worker" as const,
			worker,
			running: board.sessions.filter((session) => session.worker === worker.name).length,
		})),
	];
}

const GROUP_LABELS: Record<Section["kind"], string> = { channel: "channels", tasks: "tasks", worker: "workers" };

/** Channels, task groups and workers, each under a dim label and separated by a blank line. */
export function sidebarColumn(sections: Section[], selected: number, focused: boolean): Column {
	const header = (i: number): string[] => {
		const kind = sections[i]!.kind;
		if (i > 0 && sections[i - 1]!.kind === kind) return [];
		return [...(i > 0 ? [""] : []), theme.dim(GROUP_LABELS[kind])];
	};
	const headerLines = sections.slice(0, selected + 1).reduce((sum, _, i) => sum + header(i).length, 0);

	return {
		width: 24,
		scrollTo: selected + headerLines,
		render: (width) =>
			sections.flatMap((section, i) => {
				const line = spread(...label(section, i === selected), width);
				return [...header(i), i === selected && focused ? highlight(line, width) : line];
			}),
	};
}

function label(section: Section, selected: boolean): [string, string] {
	switch (section.kind) {
		case "channel": {
			const { name, unread } = section.channel;
			return [`${theme.dim("#")} ${emphasis(name, selected || unread > 0)}`, unread > 0 ? theme.dim(String(unread)) : ""];
		}
		case "tasks":
			return [`${statusIcon(section.status)} ${emphasis(section.status, selected)}`, theme.dim(String(section.count))];
		case "worker": {
			const { worker, running } = section;
			return [emphasis(worker.name, selected || running > 0), running > 0 ? theme.dim(`×${running}`) : ""];
		}
	}
}
