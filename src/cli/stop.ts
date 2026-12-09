import { defineCommand } from "citty";
import { stop } from "./server-process.ts";

export default defineCommand({
  meta: { name: "stop", description: "Stop the board" },
  run: async () => {
    console.log((await stop()) ? "Stopped." : "No board runs.");
  },
});
