import { type ConversationId, defineDoc, type HarnessOptions, type Tx } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Sandboxes } from "./sandboxes.ts";

/** Which room's sandbox a conversation works in. Whoever creates a conversation writes it. */
const SandboxDoc = defineDoc<{ room?: number }>({
  kind: "board.sandbox",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({}),
  checkpointWhen: () => false,
});

/** Puts `conversation` in a room's sandbox. */
export async function assignSandbox(tx: Tx, conversation: ConversationId, room: number): Promise<void> {
  (await tx.doc(SandboxDoc, conversation)).room = room;
}

/** Puts `to` in the sandbox `from` works in. */
export async function shareSandbox(tx: Tx, from: ConversationId, to: ConversationId): Promise<void> {
  const { room } = await tx.doc(SandboxDoc, from);
  if (room !== undefined) await assignSandbox(tx, to, room);
}

/** What the environment guard reads of a room: only an open room gives a conversation a sandbox. */
export type SandboxRoomState = { state: "open" | "closed" | "expired" };

/**
 * The environment of each tool call: the room's sandbox, which Pi's coding tools run in. A room that is closed, closing
 * or over refuses it, so no manager's or worker's run starts the VM of a closed room; a message reopens the room first.
 */
export function sandboxEnv(
  sandboxes: Sandboxes,
  roomState: (room: number) => Promise<SandboxRoomState>,
): NonNullable<HarnessOptions["env"]> {
  return async ({ conversationId, read }, context): Promise<ExecutionEnv | undefined> => {
    const room = (await read.snapshot(SandboxDoc, conversationId, context))?.room;
    if (room === undefined) return undefined;
    const { state } = await roomState(room);
    if (state !== "open")
      throw new Error(
        state === "expired"
          ? `Room #${room} is over: its sandbox was removed.`
          : `Room #${room} is closed; its sandbox isn't running.`,
      );
    return sandboxes.env(room, context.abortSignal);
  };
}
