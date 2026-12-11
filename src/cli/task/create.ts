import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print, textOf } from "../output.ts";

export default defineCommand({
  meta: { name: "create", description: "Create a task; prints its id" },
  args: {
    title: { type: "string", alias: "t", required: true, description: "Its title" },
    description: { type: "string", alias: "d", description: "Its description; - reads it from stdin" },
    status: { type: "string", alias: "s", description: "A status from board.yaml; the first by default" },
    labels: { type: "string", alias: "l", description: "Labels from board.yaml, separated by commas" },
    ...json,
  },
  run: async ({ args }) => {
    const description = args.description === undefined ? "" : await textOf(args.description);
    const labels = names([args.labels ?? ""]);
    const task = await (await client()).task.create({ title: args.title, description, status: args.status, labels });
    print(task, task.id, args.json);
  },
});
