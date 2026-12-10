import { defineCommand } from "citty";
import { client } from "./client.ts";

export default defineCommand({
  meta: { name: "dash", description: "Open the dashboard of the running board" },
  run: async () => {
    await client();
    const { openTui } = await import("../tui/index.ts");
    await openTui();
  },
});
