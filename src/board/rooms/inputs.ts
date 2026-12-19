import {
  type ConversationId,
  defineDoc,
  type InputSubmissionDraft,
  type SubmissionNotify,
  type Tx,
} from "@earendil-works/pi-durable";
import { MessageEntry } from "../../shared/transcript.ts";

/** A message waiting for the room's sandbox to be ready before it reaches the manager. */
export type PendingInput = {
  requestId: string;
  from: string;
  text: string;
  whenBusy: "steer" | "followUp";
};

/** Inputs waiting for the room's next sandbox start attempt, per manager conversation. */
export const PendingInputs = defineDoc<{ items: PendingInput[] }>({
  kind: "board.inputs",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** Stops withdraw the room's pending inputs, as they withdraw inputs already queued in the conversation. */
export async function clearPendingInputs(tx: Tx, conversationId: ConversationId): Promise<void> {
  (await tx.doc(PendingInputs, conversationId)).items = [];
}

/**
 * `from`'s input, recorded as a `board.message` beside the model's user message, so readers know who sent it:
 * `coding agent`, `board`, `manager`, or a worker (`#2 engineer`). It steers a run under way unless `whenBusy` says
 * otherwise; an idle conversation starts one. With `onAbort: "keep"`, a stop leaves it queued for the next run.
 */
export function input(
  from: string,
  text: string,
  options: {
    whenBusy?: "steer" | "followUp";
    requestId?: string;
    notify?: SubmissionNotify;
    onAbort?: "keep";
  } = {},
): InputSubmissionDraft {
  return {
    type: "input",
    content: `[${from}]\n${text}`,
    whenBusy: options.whenBusy ?? "steer",
    entry: { kind: MessageEntry.kind, data: { from } },
    ...(options.requestId && { requestId: options.requestId }),
    ...(options.notify && { notify: options.notify }),
    ...(options.onAbort && { onAbort: options.onAbort }),
  };
}

/** `#2 engineer` for the worker `2-engineer`. */
export function workerLabel(id: string): string {
  const [number = "", ...role] = id.split("-");
  return `#${number} ${role.join("-")}`;
}
