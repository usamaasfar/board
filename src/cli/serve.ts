import { defineCommand } from "citty";

export default defineCommand({
  meta: { name: "serve", description: "Run the server in the foreground", hidden: true },
  run: async () => {
    const { serve } = await import("../server/index.ts");
    try {
      await serve();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  },
});
