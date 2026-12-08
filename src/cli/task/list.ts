import { defineCommand } from "citty";
import { client, snapshot } from "../client.ts";
import { json, print, taskLine } from "../output.ts";

export default defineCommand({
  meta: { name: "list", description: "List tasks" },
  args: {
    status: { type: "string", description: "Filter by status from board.yaml" },
    ...json,
  },
  run: async ({ args }) => {
    const { tasks } = await snapshot(await client());
    const matches = args.status === undefined ? tasks : tasks.filter((task) => task.status === args.status);
    print(matches, matches.map(taskLine).join("\n") || "No tasks.", args.json);
  },
});
