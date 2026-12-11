import { defineCommand } from "citty";
import { taskLine } from "../../format.ts";
import { client } from "../client.ts";
import { json, names, print, textOf } from "../output.ts";

export default defineCommand({
  meta: { name: "update", description: "Change a task; several ids take only a status or labels" },
  args: {
    id: { type: "positional", required: true, description: "Task ids: 3, t-3" },
    title: { type: "string", alias: "t", description: "A new title" },
    description: { type: "string", alias: "d", description: "A new description; - reads it from stdin" },
    status: { type: "string", alias: "s", description: "A status from board.yaml" },
    labels: { type: "string", alias: "l", description: 'Replace labels (comma-separated); "" clears them' },
    ...json,
  },
  run: async ({ args }) => {
    const ids = names([args.id, ...args._.slice(1)]);
    if (ids.length > 1 && (args.title !== undefined || args.description !== undefined)) {
      console.error("Several tasks take only --status and --labels.");
      process.exit(1);
    }
    const description = args.description === undefined ? undefined : await textOf(args.description);
    const labels = args.labels === undefined ? undefined : names([args.labels]);
    const board = await client();
    const tasks = [];
    for (const id of ids)
      tasks.push(await board.task.update({ id, title: args.title, description, status: args.status, labels }));
    print(tasks, tasks.map(taskLine).join("\n"), args.json);
  },
});
