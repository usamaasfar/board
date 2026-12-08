import { defineCommand } from "citty";
import { taskCard } from "../../format.ts";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "show", description: "Show a task" },
  args: {
    id: { type: "positional", required: true, description: "Task id: t-3 or 3" },
    ...json,
  },
  run: async ({ args }) => {
    const task = await (await client()).task.show({ id: args.id });
    print(task, taskCard(task), args.json);
  },
});
