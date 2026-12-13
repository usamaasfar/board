/**
 * Messages out of managers' and sessions' entries, shared by the runtime, MCP and the TUI. Inputs Board submits are
 * placed as `board.message` entries: who sent it and when, beside the model's user message, which holds the text and
 * images once. Answers are the model's own assistant entries.
 */
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { defineEntry, type EntryRecord } from "@earendil-works/pi-durable";

/** Who sent an input, and when: `coding agent`, `board`, `manager`, or a session (`#2 engineer`). */
export const MessageEntry = defineEntry<{ from: string; at: number }>("board.message");

/** The tool that attaches an image to its caller's next answer. */
export const SHARE_IMAGE = "share_image";

/** A message as a room or session shows it. `images` counts the images it carries. */
export type Message = { id: number; from: string; text: string; at: number; images: number };

/** An input's model content: a `[from]` line, the text, then each image after a line naming its reference. */
export function inputContent(from: string, text: string, images: { ref: string; image: ImageContent }[] = []) {
  const content: (TextContent | ImageContent)[] = [{ type: "text", text: `[${from}]\n${text}` }];
  for (const { ref, image } of images) content.push({ type: "text", text: `[image ${ref}]` }, image);
  return content;
}

/**
 * An entry as a message: an input Board submitted, or an answer that ended a run, from `answerer` (`manager`, or a
 * session), or why it failed. Anything else (tool calls, thinking) isn't one.
 */
export function messageOf(entry: EntryRecord, answerer = "manager"): Message | undefined {
  const { id } = entry;
  const message = entry.model?.[0];
  if (MessageEntry.is(entry) && message?.role === "user") {
    const { from, at } = entry.data;
    const parts =
      typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    const text = parts
      .flatMap((part) => (part.type === "text" && !part.text.startsWith("[image ") ? [part.text] : []))
      .join("\n")
      .replace(`[${from}]\n`, "")
      .trim();
    return { id, from, at, text, images: imagesOf(entry).length };
  }
  if (message?.role !== "assistant") return undefined;
  // When it was written: `timestamp` is when its request started.
  const at = message.timestamp + (message.durationMs ?? 0);
  if (message.stopReason === "error" || message.stopReason === "aborted")
    return { id, from: answerer, text: `(${message.errorMessage ?? message.stopReason})`, at, images: 0 };
  if (message.stopReason !== "stop") return undefined;
  const text = message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
  return text ? { id, from: answerer, text, at, images: 0 } : undefined;
}

/** The images an input or a tool result carries, in order. */
export function imagesOf(entry: EntryRecord): ImageContent[] {
  const message = entry.model?.[0];
  if ((message?.role !== "user" && message?.role !== "toolResult") || typeof message.content === "string") return [];
  return message.content.filter((part): part is ImageContent => part.type === "image");
}

/** The images a `share_image` call returned: what its caller's next answer carries. */
export function sharedImages(entry: EntryRecord): ImageContent[] {
  const message = entry.model?.[0];
  if (message?.role !== "toolResult" || message.toolName !== SHARE_IMAGE || message.isError) return [];
  return imagesOf(entry);
}

/** The tool calls an answer makes, each as a line: the tool, then its first text argument (`bash  bun test`). */
export function toolCalls(entry: EntryRecord): { id: string; name: string; line: string }[] {
  const message = entry.model?.[0];
  if (message?.role !== "assistant") return [];
  return message.content.flatMap((part) => {
    if (part.type !== "toolCall") return [];
    const argument = Object.values(part.arguments).find((value) => typeof value === "string");
    const line = argument ? `${part.name}  ${argument.trim().split("\n")[0]}` : part.name;
    return [{ id: part.id, name: part.name, line }];
  });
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
