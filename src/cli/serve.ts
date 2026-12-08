import { defineCommand } from "citty";

export default defineCommand({
  meta: { name: "serve", description: "Run the server in the foreground" },
  run: async () => {
    const { serve } = await import("../server/index.ts");
    await serve(process.cwd());
  },
});
