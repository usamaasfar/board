import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { InputSubmissionDraft, SubmissionNotify } from "@earendil-works/pi-durable";
import { MessageEntry } from "../../shared/transcript.ts";
import type { Room } from "../state.ts";

/** An input's model content: a `[from]` line, the text, then each image after a line naming its reference. */
export function inputContent(from: string, text: string, images: { ref: string; image: ImageContent }[] = []) {
  const content: (TextContent | ImageContent)[] = [{ type: "text", text: `[${from}]\n${text}` }];
  for (const { ref, image } of images) content.push({ type: "text", text: `[image ${ref}]` }, image);
  return content;
}

/**
 * `from`'s input, recorded as a `board.message` beside the model's user message. It steers a run under way unless
 * `whenBusy` says otherwise; an idle conversation starts one.
 */
export function input(
  from: string,
  content: InputSubmissionDraft["content"],
  requestId: string,
  options: { whenBusy?: "steer" | "followUp"; notify?: SubmissionNotify } = {},
): InputSubmissionDraft {
  return {
    type: "input",
    content,
    requestId,
    entry: { kind: MessageEntry.kind, data: { from, at: Date.now() } },
    whenBusy: options.whenBusy ?? "steer",
    ...(options.notify && { notify: options.notify }),
  };
}

/** A passive note from Board in a conversation: the model reads it with its next input, and nothing starts a run. */
export function notice(text: string, requestId?: string) {
  const at = Date.now();
  return {
    type: "write" as const,
    ...(requestId && { requestId }),
    entry: {
      kind: MessageEntry.kind,
      data: { from: "board", at },
      model: [{ role: "user" as const, content: inputContent("board", text), timestamp: at }],
    },
  };
}

/** What the manager reads first when its closed room opens again. */
export function reopenNote(room: Room): string {
  const closed = room.closedAt ? new Date(room.closedAt).toISOString() : "earlier";
  return `This room was closed ${closed} and is open again. Its sessions were stopped, and its close said where its work is: on ${room.branch}, or still in its sandbox.`;
}
