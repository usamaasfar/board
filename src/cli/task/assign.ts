import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, print, taskLine } from "../output.ts";

export default defineCommand({
  meta: { name: "assign", description: "Assign a task to a session, or to a worker, which starts a new session" },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    to: { type: "positional", required: true, description: "Session (tester-1) or worker (tester)" },
    ...json,
  },
  run: async ({ args }) => {
    const task = await (await client()).task.assign({ id: args.id, to: args.to });
    print(task, taskLine(task), args.json);
  },
});
