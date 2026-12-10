import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

export default defineCommand({
  meta: { name: "assign", description: "Assign a task to sessions; each gets it in full" },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    sessions: { type: "positional", required: true, description: "Sessions: frontender-2 reviewer-1" },
    thread: { type: "string", description: "A thread with the context (api/23); they join it" },
    ...json,
  },
  run: async ({ args }) => {
    const sessions = names([args.sessions, ...args._.slice(2)]);
    const task = await (await client()).task.assign({ id: args.id, sessions, thread: args.thread });
    print(task, `${task.id}  assigned to ${sessions.join(", ")}`, args.json);
  },
});
