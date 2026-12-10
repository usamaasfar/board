import { defineCommand } from "citty";
import { taskCard } from "../../format.ts";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Show tasks in full" },
  args: {
    id: { type: "positional", required: true, description: "Task ids: 3, t-3" },
    ...json,
  },
  run: async ({ args }) => {
    const board = await client();
    const tasks = [];
    for (const id of names([args.id, ...args._.slice(1)])) tasks.push(await board.task.show({ id }));
    print(tasks.length === 1 ? tasks[0] : tasks, tasks.map(taskCard).join("\n\n"), args.json);
  },
});
