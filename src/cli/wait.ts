import { defineCommand } from "citty";
import type { Board } from "../contract/index.ts";
import { client } from "./client.ts";
import { names } from "./output.ts";

export default defineCommand({
  meta: {
    name: "wait",
    description: "Wait until sessions are idle: session ids, task ids (their assignees) or sandboxes (their sessions)",
  },
  args: {
    ids: { type: "positional", required: true, description: "frontender-2, t-3, sb-4" },
    timeout: { type: "string", description: "Give up after this many seconds (exit 1)" },
  },
  run: async ({ args }) => {
    const ids = names([args.ids, ...args._.slice(1)]);
    const signal = args.timeout === undefined ? undefined : AbortSignal.timeout(Number(args.timeout) * 1000);
    try {
      for await (const board of await (await client()).board(undefined, { signal })) {
        const sessions = ids.flatMap((id) => sessionsOf(board, id));
        if (!sessions.some((id) => board.busy.includes(id))) {
          return console.log(`Idle: ${sessions.join(", ") || "nothing to wait for"}.`);
        }
      }
    } catch (error) {
      if (!signal?.aborted) throw error;
      console.error("Timed out.");
      process.exit(1);
    }
  },
});

/** The sessions `id` stands for: a session, a task's assignees, or the sessions in a sandbox. */
function sessionsOf(board: Board, id: string): string[] {
  if (board.sessions.some((session) => session.id === id)) return [id];
  if (board.sandboxes.some((sandbox) => sandbox.id === id)) {
    return board.sessions.filter((session) => session.sandbox === id).map((session) => session.id);
  }
  const taskId = /^\d+$/.test(id) ? `t-${id}` : id.toLowerCase();
  const task = board.tasks.find((task) => task.id === taskId);
  if (task) return task.assignees;
  console.error(`No session, task or sandbox "${id}".`);
  process.exit(1);
}
