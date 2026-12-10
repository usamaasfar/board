import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "delete", description: "Delete a session's conversation for good (not supported yet)" },
  args: { id: { type: "positional", required: true, description: "Session id" } },
  run: async ({ args }) => {
    await (await client()).session.delete({ id: args.id });
    console.log(`Deleted ${args.id}.`);
  },
});
