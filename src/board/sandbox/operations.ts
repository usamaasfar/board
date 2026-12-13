import { defineTask } from "@earendil-works/pi-durable";
import { input, inputContent, notice, reopenNote } from "../rooms/inputs.ts";
import { copy, findRoom, readState, StateDoc } from "../state.ts";
import type { Sandboxes } from "./sandboxes.ts";

/** What a sandbox operation does: a Git transfer between the repo and a room, or a closed room's cleanup. */
export type Operation = { room: number } & ({ op: "pull" | "push"; branch: string } | { op: "close" });

/** The kind of the operations' tasks in the task graph. */
export const OPERATION = "board.sandbox";

/** An operation under way as its room shows it: `pull main`, `close`. */
export const operationLabel = (operation: Operation) =>
  operation.op === "close" ? "close" : `${operation.op} ${operation.branch}`;

/**
 * A Git transfer or a close, as a durable task: it exists before the coding agent hears it was accepted, and its
 * result lands in the room's history in the commit that ends it, so it's reported exactly once. A restart runs it
 * again from the top; each step checks what's already done (a commit made, a branch moved, an unfinished merge) instead
 * of replaying blindly. A background task of the Board's own conversation: stopping or closing a room never reaches it.
 */
export function sandboxOperation(sandboxes: Sandboxes) {
  return defineTask<Operation, { phase: "run" } | { phase: "deliver"; text: string; delivered: number }, string>({
    name: OPERATION,
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      run: async (task, runtime, context) => {
        const operation = task.input;
        const room = findRoom(await readState(runtime), operation.room);
        const manager = await runtime.conversation(room.conversation, context);
        if (!manager) throw new Error(`#${room.id} has no manager conversation.`);
        let text: string;
        let act = false;
        let failed = false;
        try {
          if (operation.op === "close") {
            // The room's work stops first, so nothing writes to the clone while it's saved.
            await manager.abort(context, { background: true });
            text = `Closed #${room.id}. ${await sandboxes.close(room)}`;
          } else if (operation.op === "pull") {
            const result = await sandboxes.pull(room, operation.branch);
            text = result.text;
            act = result.status !== "unchanged";
            failed = result.status === "conflicted";
          } else text = await sandboxes.push(room, operation.branch);
        } catch (error) {
          const what = operation.op === "close" ? `Closing #${room.id}` : `sandbox_${operation.op} ${operation.branch}`;
          const kept = operation.op === "close" ? " The sandbox stays as it was, its work in it." : "";
          text = `${what} failed: ${error instanceof Error ? error.message : String(error)}${kept}`;
          failed = true;
        }
        const requestId = `sandbox-${task.id}`;
        await runtime.commit(async (tx) => {
          const state = await tx.doc(StateDoc);
          const current = findRoom(state, room.id);
          const reopen = operation.op === "close" && current.closing?.reopen === true;
          // Work the room must act on (merged commits, conflicts) wakes its manager; the rest is history it reads later.
          if (act && current.closedAt === undefined)
            await manager.admit(tx, input("board", inputContent("board", text), requestId));
          else await manager.admit(tx, notice(reopen ? `${text}\n\n${reopenNote(current)}` : text, requestId));
          current.activeAt = Date.now();
          if (operation.op !== "close")
            return {
              status: "terminal",
              outcome: failed ? { status: "failed", error: { message: text } } : { status: "completed", result: text },
            };
          // Nothing of the close is left to reach the room: it opens again for what was sent meanwhile.
          if (reopen) delete current.closedAt;
          return { status: "running", checkpoint: { phase: "deliver", text, delivered: 0 } };
        }, context);
      },
      /**
       * Gives the manager what the coding agent sent while its room was closing, a message a commit (Pi admits one
       * input a commit), each in the same commit that takes it from the room; what's sent meanwhile joins the end.
       */
      deliver: async (task, runtime, context) => {
        const { text, delivered } = task.state.checkpoint;
        const room = findRoom(await readState(runtime), task.input.room);
        const manager = await runtime.conversation(room.conversation, context);
        if (!manager) throw new Error(`#${room.id} has no manager conversation.`);
        await runtime.commit(async (tx) => {
          const current = findRoom(await tx.doc(StateDoc), room.id);
          const next = current.closing?.messages[0];
          if (next)
            await manager.admit(
              tx,
              input("coding agent", copy(next.content), next.requestId, { whenBusy: "followUp" }),
            );
          // A message or a reopen can come after the close's last step: the room opens for it here.
          if (current.closing?.reopen) delete current.closedAt;
          if (next) {
            current.closing?.messages.shift();
            return { status: "running", checkpoint: { phase: "deliver", text, delivered: delivered + 1 } };
          }
          delete current.closing;
          return { status: "terminal", outcome: { status: "completed", result: text } };
        }, context);
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}
