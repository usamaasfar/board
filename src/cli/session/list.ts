import { defineCommand } from "citty";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "ls", alias: "list", description: "List sessions: activity, sandbox and tasks" },
  args: {
    agent: { type: "string", alias: "a", description: "Only this agent's sessions" },
    ...json,
  },
  run: async ({ args }) => {
    const { sessions, busy, tasks } = await snapshot(await client());
    const matches = sessions.filter((session) => args.agent === undefined || session.agent === args.agent);
    const lines = matches.map((session) => {
      const own = tasks.filter((task) => task.assignees.includes(session.id)).map((task) => task.id);
      const activity = busy.includes(session.id) ? "working" : "idle";
      return `${session.id}  ${activity}  ${session.sandbox ?? "no sandbox"}${own.length ? `  ${own.join(", ")}` : ""}`;
    });
    print(matches, lines.join("\n") || "No sessions.", args.json);
  },
});
