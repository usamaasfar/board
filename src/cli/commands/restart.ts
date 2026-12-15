import { defineCommand } from "citty";
import { each } from "../boards.ts";
import { launch } from "./start.ts";
import { halt, target } from "./stop.ts";

export default defineCommand({
  meta: { name: "restart", description: "Stop and start a Board from its registered configuration, keeping its URL" },
  args: target,
  run: ({ args }) =>
    each(args.name, args.all === true, async (reg) => {
      await halt(reg);
      await launch(reg);
      return `${reg.name} restarted.`;
    }),
});
