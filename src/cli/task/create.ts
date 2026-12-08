import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, print, taskCard } from "../output.ts";

export default defineCommand({
  meta: { name: "create", description: "Create a task" },
  args: {
    title: { type: "positional", required: true, description: "Task title" },
    description: { type: "string", alias: "d", description: "Task description" },
    ...json,
  },
  run: async ({ args }) => {
    const task = await (await client()).task.create({ title: args.title, description: args.description });
    print(task, taskCard(task), args.json);
  },
});
