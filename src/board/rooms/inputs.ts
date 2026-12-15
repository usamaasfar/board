import type { InputSubmissionDraft, SubmissionNotify } from "@earendil-works/pi-durable";
import { MessageEntry } from "../../shared/transcript.ts";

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
