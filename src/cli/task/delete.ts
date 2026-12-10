import { defineCommand } from "citty";
import { client } from "../client.ts";
import { names } from "../output.ts";

export default defineCommand({
  meta: { name: "delete", description: "Delete tasks for good; their assignees hear of it" },
  args: { id: { type: "positional", required: true, description: "Task ids: 3, t-3" } },
  run: async ({ args }) => {
    const tasks = await (await client()).task.delete({ ids: names([args.id, ...args._.slice(1)]) });
    console.log(`Deleted ${tasks.map((task) => task.id).join(", ")}.`);
  },
});
