import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

export default defineCommand({
  meta: { name: "assign", description: "Assign a task to sessions, or to agents, which start new sessions" },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    to: { type: "positional", required: true, description: "Sessions (frontender-2) and agents (frontender)" },
    sandbox: { type: "string", description: "Start the new sessions in this sandbox (sb-4)" },
    thread: { type: "string", description: "A thread with the context (api/23); they join it" },
    ...json,
  },
  run: async ({ args }) => {
    const to = names([args.to, ...args._.slice(2)]);
    const result = await (await client()).task.assign({ id: args.id, to, sandbox: args.sandbox, thread: args.thread });
    const sessions = result.sessions.map((session) => session.id).join(", ");
    print(result, `${result.task.id}  assigned to ${sessions} in ${result.sessions[0]?.sandbox}`, args.json);
  },
});
