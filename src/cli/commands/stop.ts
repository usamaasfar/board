import { stat } from "node:fs/promises";
import { defineCommand } from "citty";
import { boardPaths } from "../../config/paths.ts";
import { lockBoard } from "../../server/lock.ts";
import { each, health, post, type Registration } from "../boards.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const target = {
  name: { type: "positional", required: false, description: "A Board's name" },
  all: { type: "boolean", description: "Every Board" },
} as const;

/** Asks the Board to stop, and waits until it has. False when it wasn't running. */
export async function halt(reg: Registration): Promise<boolean> {
  const running = !!(await health(reg));
  if (running) await post(reg, "/board/stop");
  const file = boardPaths(reg.name).lock;
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await stat(file);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return running;
      throw error;
    }
    const lock = lockBoard(file, false);
    if (lock) {
      lock.close();
      return running;
    }
    if (Date.now() >= deadline) throw new Error("didn't release its workspace lock within 30 seconds.");
    await sleep(100);
  }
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
