import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "stop", description: "Stop a sandbox's VM; the next command in it starts it again" },
  args: { id: { type: "positional", required: true, description: "Sandbox id: sb-4" } },
  run: async ({ args }) => {
    await (await client()).sandbox.stop({ id: args.id });
    console.log(`Stopped ${args.id}.`);
  },
});
