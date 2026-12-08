import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "stop", description: "Stop a session's current run; the session stays" },
  args: { id: { type: "positional", required: true, description: "Session id" } },
  run: async ({ args }) => {
    await (await client()).session.stop({ id: args.id });
    console.log(`Stopped ${args.id}.`);
  },
});
