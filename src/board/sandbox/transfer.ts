import { type ConversationId, defineTask } from "@earendil-works/pi-durable";
import { ABORTED, COMPLETED } from "../outcomes.ts";
import { input } from "../rooms/inputs.ts";
import type { Sandboxes } from "./sandboxes.ts";

type Transfer = { room: number; manager: ConversationId } & (
  | { direction: "pull"; branch: string }
  | { direction: "push"; branch?: string }
);

/**
 * Moves a room's work between the repository and its sandbox, then tells the room's manager how it went.
 * Git's own checks guard both directions, so a rerun after a restart is safe, and the manager hears of it once.
 */
export function createTransferTask(sandboxes: Sandboxes) {
  return defineTask<Transfer, { phase: "run" }, null>({
    name: "board.transfer",
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      run: async (task, runtime, context) => {
        const { room, manager, direction } = task.input;
        let report: string;
        try {
          report =
            task.input.direction === "pull"
              ? await sandboxes.pull(room, task.input.branch)
              : await sandboxes.push(room, task.input.branch);
        } catch (error) {
          report = `${direction} failed: ${error instanceof Error ? error.message : String(error)}`;
        }
        const conversation = await runtime.conversation(manager, context);
        await conversation?.submit(
          input("board", `[sandbox] ${report}`, {
            whenBusy: "followUp",
            requestId: `transfer-${task.id}`,
            onAbort: "keep",
          }),
          context,
        );
        await runtime.commit(() => COMPLETED, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ABORTED, context),
  });
}
