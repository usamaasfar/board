import { defineCommand } from "citty";
import { client, snapshot } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "counts", description: "How many tasks are in each status", hidden: true },
  args: json,
  run: async ({ args }) => {
    const { statuses, tasks } = await snapshot(await client());
    const counts = statuses.map((status) => ({
      status: status.name,
      tasks: tasks.filter((task) => task.status === status.name).length,
    }));
    const width = Math.max(...statuses.map((status) => status.name.length));
    print(counts, counts.map((count) => `${count.status.padEnd(width)}  ${count.tasks}`).join("\n"), args.json);
  },
});
