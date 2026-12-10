import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: {
    name: "pull",
    description: "Bring a sandbox's work, committed or not, to its branch in the repo (board/sb-4)",
  },
  args: { id: { type: "positional", required: true, description: "Sandbox id: sb-4" } },
  run: async ({ args }) => {
    console.log(await (await client()).sandbox.pull({ id: args.id }));
  },
});
