import { defineCommand } from "citty";
import { each, health, post, type Registration } from "../boards.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const target = {
  name: { type: "positional", required: false, description: "A Board's name" },
  all: { type: "boolean", description: "Every Board" },
} as const;

/** Asks the Board to stop, and waits until it has. False when it wasn't running. */
export async function halt(reg: Registration): Promise<boolean> {
  if (!(await health(reg))) return false;
  await post(reg, "/board/stop");
  for (let waited = 0; await health(reg); waited += 100) {
    if (waited > 30_000) throw new Error("didn't stop.");
    await sleep(100);
  }
  return true;
}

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
