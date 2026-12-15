import { defineCommand } from "citty";
import { serve } from "../../server/serve.ts";

/** What `board start` runs in the background: one Board's process. */
export default defineCommand({
  meta: { name: "serve", description: "Run a Board in this process", hidden: true },
  args: {
    path: { type: "positional", required: true, description: "A board.yaml, or the directory with one" },
    port: { type: "string", required: true },
  },
  run: ({ args }) => serve(args.path, Number(args.port)),
});
