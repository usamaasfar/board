import { defineCommand } from "citty";
import { client } from "../client.ts";

export default defineCommand({
  meta: { name: "push", description: "Merge the repo's branch (board/sb-4) into its sandbox; its sessions hear of it" },
  args: { id: { type: "positional", required: true, description: "Sandbox id: sb-4" } },
  run: async ({ args }) => {
    console.log(await (await client()).sandbox.push({ id: args.id }));
  },
});
