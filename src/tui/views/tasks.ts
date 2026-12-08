import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Task } from "../../contract/index.ts";
import type { Column } from "../frame.ts";
import { ago, field, spread } from "../text.ts";
import { emphasis, theme } from "../theme.ts";
import { listColumn } from "./list.ts";

export function taskList(tasks: Task[], selected: number, focused: boolean): Column {
  return listColumn(tasks, selected, focused, (task, isSelected, width) => [
    spread(emphasis(task.title, isSelected), theme.dim(ago(task.updatedAt)), width),
    theme.dim(`${task.id}${task.assignee ? ` · ${task.assignee}` : ""}`),
  ]);
}

export function taskDetail(task: Task | undefined): Column {
  return {
    width: 40,
    render: (width) => {
      if (!task) return [];
      return [
        theme.strong(task.title),
        "",
        ...(task.description ? [...wrapTextWithAnsi(task.description, width).map(theme.text), ""] : []),
        field("id", theme.text(task.id)),
        field("status", theme.text(task.status)),
        field("assignee", theme.text(task.assignee ?? "nobody")),
        field("created", theme.text(ago(task.createdAt))),
      ];
    },
  };
}
