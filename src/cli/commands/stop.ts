import { defineCommand } from "citty";
import { each, target } from "../boards.ts";
import { halt } from "../process.ts";

export default defineCommand({
  meta: {
    name: "stop",
    description: "Stop a Board. Its rooms and their work are kept, and continue when it starts again.",
  },
  args: target,
  run: ({ args }) =>
    each(args.name, args.all === true, async (reg) =>
      (await halt(reg)) ? `${reg.name} stopped.` : `${reg.name} isn't running.`,
    ),
});
