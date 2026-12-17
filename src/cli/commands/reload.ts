import { defineCommand } from "citty";
import { each, health, post } from "../boards.ts";
import { target } from "./stop.ts";

export default defineCommand({
  meta: { name: "reload", description: "Apply a changed board.yaml to a running Board without stopping its work" },
  args: target,
  run: ({ args }) =>
    each(args.name, args.all === true, async (reg) => {
      if (!(await health(reg))) throw new Error("isn't running: board start applies its board.yaml.");
      const { ok, error, warnings = [] } = await post(reg, "/board/reload");
      if (!ok) throw new Error(`kept its configuration: ${error}`);
      for (const warning of warnings) console.warn(warning);
      return `${reg.name} reloaded.`;
    }),
});
