import { defineCommand } from "citty";
import { taskLine } from "../../format.ts";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "ls", alias: "list", description: "List tasks" },
  args: {
    status: { type: "string", alias: "s", description: "Only this status" },
    assignee: {
      type: "string",
      alias: "a",
      description: "Only tasks assigned to this session, or a session of this agent",
    },
    ...json,
  },
  run: async ({ args }) => {
    const { tasks, sessions } = await snapshot(await client());
    const assigned = (id: string) =>
      id === args.assignee || sessions.some((session) => session.id === id && session.agent === args.assignee);
    const matches = tasks.filter(
      (task) =>
        (args.status === undefined || task.status === args.status) &&
        (args.assignee === undefined || task.assignees.some(assigned)),
    );
    print(matches, matches.map(taskLine).join("\n") || "No tasks.", args.json);
  },
});
