import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "resume", description: "Go on with a session's run that stopped or failed, where it left off" },
  args: { id: { type: "positional", required: true, description: "Session id" } },
  run: async ({ args }) => {
    await (await client()).session.resume({ id: args.id });
    console.log(`Resumed ${args.id}.`);
  },
});
