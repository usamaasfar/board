import { defineTask } from "@earendil-works/pi-durable";
import { inputContent, MessageEntry, notice } from "../../transcript.ts";
import { type Board, crashPoint } from "../board.ts";
import { StateDoc } from "../state.ts";

/** What a sandbox task does: a Git transfer between the repo and a room, or a closed room's cleanup. */
export type SandboxWork = { op: "pull" | "push"; branch: string } | { op: "close"; branch?: never };

/**
 * A Git transfer or a close, as a durable task: it exists before the coding agent hears it was accepted, and its
 * result lands in the room's history in the commit that ends it, so it's reported exactly once. A restart runs it
 * again from the top; each step checks what's already done (a commit made, a branch moved, an unfinished merge) instead
 * of replaying blindly. A background task of the Board's own conversation: stopping or closing a room never reaches it.
 */
export function SandboxTask(board: () => Board) {
  return defineTask<{ room: number } & SandboxWork, { phase: "run" }, string>({
    name: "board.sandbox",
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      run: async (task, runtime, context) => {
        const b = board();
        const { input } = task;
        let room = await b.room(input.room);
        let text: string;
        let act = false;
        try {
          if (input.op === "close") {
            // Stop the room's work first, so nothing writes to the clone while it's saved.
            await b.cancel(room);
            crashPoint("close-stopped");
            room = await b.room(input.room);
            text =
              room.closedAt === undefined
                ? `#${room.id} opened again before its sandbox was removed, so it stays.`
                : `Closed #${room.id}. ${await b.sandboxes.close(room)}`;
          } else if (input.op === "pull") ({ text, act } = await b.sandboxes.pull(room, input.branch));
          else text = await b.sandboxes.push(room, input.branch);
        } catch (error) {
          const what = input.op === "close" ? `Closing #${room.id}` : `sandbox_${input.op} ${input.branch}`;
          text = `${what} failed: ${error instanceof Error ? error.message : String(error)}${
            input.op === "close" ? " The sandbox stays as it was, its work in it." : ""
          }`;
          act = false;
        }
        const manager = await runtime.conversation(room.conversation, context);
        await runtime.commit(async (tx) => {
          const state = await tx.doc(StateDoc);
          const current = state.rooms.find((known) => known.id === room.id);
          const at = Date.now();
          // Work the room must act on (merged commits, conflicts) wakes its manager; the rest is history it reads later.
          if (act && current?.closedAt === undefined)
            await manager?.admit(tx, {
              type: "input",
              content: inputContent("board", text),
              requestId: `sandbox-${task.id}`,
              entry: { kind: MessageEntry.kind, data: { from: "board", at } },
              whenBusy: "steer",
            });
          else await manager?.admit(tx, notice(text, `sandbox-${task.id}`));
          if (current) current.activeAt = at;
          return { status: "terminal", outcome: { status: "completed", result: text } } as const;
        }, context);
      },
    },
    abort: (_task, runtime, context) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}
