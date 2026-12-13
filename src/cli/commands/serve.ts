import { defineCommand } from "citty";

export default defineCommand({
  meta: { name: "serve", description: "Run a Board in the foreground", hidden: true },
  args: {
    path: { type: "positional", required: true, description: "Its board.yaml" },
    port: { type: "string", required: true, description: "Its port" },
  },
  run: async ({ args }) => {
    const { serve } = await import("../../server/serve.ts");
    try {
      await serve(args.path, Number(args.port));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  },
});
