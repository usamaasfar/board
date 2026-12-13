import { defineCommand } from "citty";
import { each, reload as reloadBoard, stop as stopBoard } from "../boards.ts";

const target = {
  name: { type: "positional", required: false, description: "A Board's name" },
  all: { type: "boolean", description: "Every running Board" },
} as const;

export default defineCommand({
  meta: { name: "stop", description: "Stop a Board; its work picks up where it was when it starts again" },
  args: target,
  run: async ({ args }) => {
    const ok = await each(args.name, args.all === true, async (reg) =>
      (await stopBoard(reg)) ? `${reg.name}: stopped.` : `${reg.name} isn't running.`,
    );
    if (!ok) process.exitCode = 1;
  },
});

export const reload = defineCommand({
  meta: { name: "reload", description: "Apply a Board's changed board.yaml without stopping its work" },
  args: target,
  run: async ({ args }) => {
    const ok = await each(args.name, args.all === true, async (reg) => {
      const result = await reloadBoard(reg).catch(() => {
        throw new Error("isn't running: board start applies its board.yaml.");
      });
      if (!result.ok) throw new Error(`kept its configuration. ${result.error}`);
      if (!result.changes.length) return `${reg.name}: nothing changed.`;
      return [`${reg.name}: reloaded.`, ...result.changes.map((change) => `  ${change}`)].join("\n");
    });
    if (!ok) process.exitCode = 1;
  },
});
