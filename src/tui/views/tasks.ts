import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Task } from "../../contract/index.ts";
import type { Column } from "../frame.ts";
import { ago, field, spread } from "../text.ts";
import { emphasis, statusIcon, theme } from "../theme.ts";
import { listColumn } from "./list.ts";

export function taskList(tasks: Task[], selected: number, focused: boolean): Column {
  return listColumn(tasks, selected, focused, (task, isSelected, width) => [
    spread(emphasis(task.title, isSelected), theme.dim(ago(task.createdAt)), width),
    theme.dim(`${task.session ?? task.worker} · from ${task.createdBy}`),
  ]);
}

/** `all` resolves the tasks this one waits on. */
export function taskDetail(task: Task | undefined, all: Task[]): Column {
  return {
    width: 40,
    render: (width) => {
      if (!task) return [];
      const waitsOn = all.filter((other) => task.waitsOn.includes(other.id));
      return [
        theme.strong(task.title),
        `${statusIcon(task.status)} ${theme.text(task.status)}`,
        "",
        ...wrapTextWithAnsi(task.description, width).map(theme.text),
        "",
        field("worker", theme.text(task.session ?? task.worker)),
        field("created", theme.text(`${task.createdBy} · ${ago(task.createdAt)}`)),
        ...waitsOn.map((other, i) =>
          field(i === 0 ? "waits on" : "", `${statusIcon(other.status)} ${theme.text(other.title)}`),
        ),
        ...(task.result ? ["", ...wrapTextWithAnsi(task.result, width).map(theme.text)] : []),
      ];
    },
  };
}
