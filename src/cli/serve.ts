import { defineCommand } from "citty";

export default defineCommand({
  meta: { name: "serve", description: "Run the server in the foreground", hidden: true },
  args: { file: { type: "positional", required: true, description: "board.yaml" } },
  run: async ({ args }) => {
    const { serve } = await import("../server/index.ts");
    try {
      await serve(args.file);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  },
});
