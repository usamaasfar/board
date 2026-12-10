import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

export default defineCommand({
  meta: { name: "unassign", description: "Take sessions off a task; the sessions stay" },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    from: { type: "positional", required: true, description: "Sessions: frontender-2" },
    ...json,
  },
  run: async ({ args }) => {
    const from = names([args.from, ...args._.slice(2)]);
    const task = await (await client()).task.unassign({ id: args.id, from });
    print(task, `${task.id}  unassigned ${from.join(", ")}`, args.json);
  },
});
