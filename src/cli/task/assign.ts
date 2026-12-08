import { defineCommand } from "citty";
import { client } from "../client.ts";
import { json, names, print } from "../output.ts";

export default defineCommand({
  meta: {
    name: "assign",
    description:
      "Assign a task to sessions, or to agents, which start new sessions. New sessions share one workspace; two or more sessions in a workspace coordinate in a thread.",
  },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    to: { type: "positional", required: true, description: "Sessions (frontender-2) and agents (frontender)" },
    ws: { type: "string", description: "Start the new sessions in this workspace (ws-4)" },
    thread: { type: "string", alias: "t", description: "Post the assignment in a thread (api/23), or a new one (api)" },
    ...json,
  },
  run: async ({ args }) => {
    const to = names([args.to, ...args._.slice(2)]);
    const result = await (await client()).task.assign({ id: args.id, to, ws: args.ws, thread: args.thread });
    const lines = result.sessions.map((session) => `${session.id}  ${session.workspace ?? "cwd"}`);
    if (result.thread) lines.push(`thread ${result.thread}`);
    print(result, `${result.task.id} → ${lines.join("\n")}`, args.json);
  },
});
