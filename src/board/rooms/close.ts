import { type ConversationId, defineTask } from "@earendil-works/pi-durable";
import { ABORTED, COMPLETED } from "../outcomes.ts";
import type { Sandboxes } from "../sandbox/sandboxes.ts";

/**
 * Stops a closed room's work and its VM. The Board owns it, outside the room, so stopping the room's work
 * can't stop it. It can run again after a restart: stopping twice is harmless.
 */
export function createCloseTask(sandboxes: Sandboxes) {
  return defineTask<{ room: number; manager: ConversationId }, { phase: "stop" }, null>({
    name: "board.close",
    version: 1,
    initial: () => ({ phase: "stop" }),
    phases: {
      stop: async (task, runtime, context) => {
        const manager = await runtime.conversation(task.input.manager, context);
        await manager?.abort(context, { background: true });
        await sandboxes.stop(task.input.room);
        await runtime.commit(() => COMPLETED, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
  });
}
