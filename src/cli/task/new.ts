import { defineCommand } from "citty";
import { taskCard } from "../../format.ts";
import { client } from "../client.ts";
import { json, print, textOf } from "../output.ts";

export default defineCommand({
  meta: { name: "new", alias: "create", description: "Create a task; prints its id first" },
  args: {
    title: { type: "positional", required: true, description: "Task title" },
    description: { type: "string", alias: "d", description: "Task description; - reads it from stdin" },
    ...json,
  },
  run: async ({ args }) => {
    const description = args.description === undefined ? "" : await textOf(args.description);
    const task = await (await client()).task.create({ title: args.title, description });
    print(task, taskCard(task), args.json);
  },
});
