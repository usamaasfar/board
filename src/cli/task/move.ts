import { defineCommand } from "citty";
import { taskLine } from "../../format.ts";
import { client } from "../client.ts";
import { json, print } from "../output.ts";

export default defineCommand({
  meta: { name: "move", description: "Move a task to another status" },
  args: {
    id: { type: "positional", required: true, description: "Task id" },
    status: { type: "positional", required: true, description: "Status from board.yaml" },
    ...json,
  },
  run: async ({ args }) => {
    const task = await (await client()).task.move({ id: args.id, status: args.status });
    print(task, taskLine(task), args.json);
  },
});
