import { defineCommand } from "citty";
import { client } from "./client.ts";

export default defineCommand({
  meta: { name: "update", description: "Apply board.yaml to the running board; existing sessions keep theirs" },
  run: async () => {
    const { name } = await (await client()).update();
    console.log(`Updated ${name}.`);
  },
});
