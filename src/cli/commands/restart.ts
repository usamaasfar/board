import { defineCommand } from "citty";
import { each, running, target } from "../boards.ts";
import { halt, launch } from "../process.ts";

export default defineCommand({
  meta: { name: "restart", description: "Stop and start a Board from its registered configuration, keeping its URL" },
  args: target,
  run: ({ args }) =>
    each(
      args.name,
      args.all === true,
      async (reg) => {
        await halt(reg);
        await launch(reg);
        return `${reg.name} restarted.`;
      },
      // `restart --all` restarts Boards that are running; a named Board can still be started when stopped.
      running,
    ),
});
