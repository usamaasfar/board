import { defineCommand } from "citty";
import { ensureServer } from "./server-process.ts";

export default defineCommand({
  meta: { name: "tui", description: "Open the TUI (the default; starts the server if needed)" },
  run: async () => {
    const root = process.cwd();
    await ensureServer(root);
    const { openTui } = await import("../tui/index.ts");
    await openTui(root);
  },
});
