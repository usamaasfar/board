import { defineCommand } from "citty";
import { client, snapshot } from "../client.ts";
import { json, pageOf, paging, print } from "../output.ts";

export default defineCommand({
  meta: { name: "list", description: "List sessions, newest first: activity, sandbox and tasks" },
  args: {
    agent: { type: "string", alias: "a", description: "Only this agent's sessions" },
    ...paging,
    ...json,
  },
  run: async ({ args }) => {
    const { sessions, busy, tasks } = await snapshot(await client());
    const found = sessions.filter((session) => args.agent === undefined || session.agent === args.agent);
    const { items, more } = pageOf(found.toReversed(), args);
    const lines = items.map((session) => {
      const own = tasks.filter((task) => task.assignees.includes(session.id)).map((task) => task.id);
      const activity = busy.includes(session.id) ? "working" : "idle";
      return `${session.id}  ${activity}  ${session.sandbox ?? "no sandbox"}${own.length ? `  ${own.join(", ")}` : ""}`;
    });
    print(items, [...lines, more].filter(Boolean).join("\n") || "No sessions.", args.json);
  },
});
