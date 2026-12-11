import { defineCommand } from "citty";
import type { Board, Task } from "../../contract/index.ts";
import { matches, taskLine } from "../../format.ts";
import { client, snapshot } from "../client.ts";
import { json, names, pageOf, paging, print, timeOf } from "../output.ts";

const CLOSED = new Set(["completed", "canceled"]);

export default defineCommand({
  meta: { name: "list", description: "List tasks, last updated first; text searches titles and descriptions" },
  args: {
    query: { type: "positional", required: false, description: "Words that must all appear" },
    status: { type: "string", alias: "s", description: "Only these statuses: in-progress,in-review" },
    labels: { type: "string", alias: "l", description: "With any of these labels: bug,tui" },
    assignee: { type: "string", alias: "a", description: "Only a session's, any session's of an agent, or none" },
    after: { type: "string", description: "Updated after: 2d, 2026-12-01" },
    before: { type: "string", description: "Updated before: 2w, 2026-12-01" },
    all: { type: "boolean", description: "With closed tasks (completed, canceled)" },
    ...paging,
    ...json,
  },
  run: async ({ args }) => {
    const board = await snapshot(await client());
    const kinds = new Map(board.statuses.map((status) => [status.name, status.kind]));
    const statuses = args.status === undefined ? undefined : names([args.status]);
    const labels = args.labels === undefined ? undefined : names([args.labels]);
    const after = args.after === undefined ? undefined : timeOf(args.after);
    const before = args.before === undefined ? undefined : timeOf(args.before);
    const found = board.tasks
      .filter(
        (task) =>
          (statuses ? statuses.includes(task.status) : args.all || !CLOSED.has(kinds.get(task.status) ?? "")) &&
          (labels === undefined || labels.some((label) => task.labels.includes(label))) &&
          (args.assignee === undefined || assignedTo(board, task, args.assignee)) &&
          (after === undefined || task.updatedAt > after) &&
          (before === undefined || task.updatedAt < before) &&
          (args.query === undefined || matches(`${task.title}\n${task.description}`, args.query)),
      )
      .toSorted((a, b) => b.updatedAt - a.updatedAt);
    const { items, more } = pageOf(found, args);
    print(items, [...items.map(taskLine), more].filter(Boolean).join("\n") || "No tasks.", args.json);
  },
});

/** Whether `task` is assigned to the session `who`, to any session of the agent `who`, or, for `none`, to nobody. */
function assignedTo(board: Board, task: Task, who: string): boolean {
  if (who === "none") return task.assignees.length === 0;
  return task.assignees.some(
    (id) => id === who || board.sessions.some((session) => session.id === id && session.agent === who),
  );
}
