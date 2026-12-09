import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

export default defineCommand({
  meta: {
    name: "assign",
    description:
      "Assign a task to sessions, or to agents, which start new sessions in a sandbox. Two or more sessions in a sandbox coordinate in a thread.",
  },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    to: { type: "positional", required: true, description: "Sessions (frontender-2) and agents (frontender)" },
    sandbox: { type: "string", description: "Start the new sessions in this sandbox (sb-4)" },
    thread: { type: "string", alias: "t", description: "Post the assignment in a thread (api/23), or a new one (api)" },
    ...json,
  },
  run: async ({ args }) => {
    const to = names([args.to, ...args._.slice(2)]);
    const result = await (await client()).task.assign({ id: args.id, to, sandbox: args.sandbox, thread: args.thread });
    const lines = result.sessions.map((session) => `${session.id}  ${session.sandbox}`);
    if (result.thread) lines.push(`thread ${result.thread}`);
    print(result, `${result.task.id} → ${lines.join("\n")}`, args.json);
  },
});
