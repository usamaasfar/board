import { defineCommand } from "citty";
import { client } from "./client.ts";

export default defineCommand({
  meta: { name: "reload", description: "Apply board.yaml to the running board; existing sessions keep theirs" },
  run: async () => {
    const { name } = await (await client()).reload();
    console.log(`Reloaded ${name}.`);
  },
});
