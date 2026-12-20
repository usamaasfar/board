import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type {
  Conversation,
  ConversationId,
  Cursor,
  EntryId,
  EntryRecord,
  Harness,
  InboxState,
} from "@earendil-works/pi-durable";
import {
  messageOf,
  queuedInputs,
  type Transcript,
  type Message as TranscriptMessage,
} from "../../shared/transcript.ts";
import { observe } from "../observation.ts";
import { PendingInputs } from "./inputs.ts";

type Part = { type: string; text?: string };
type Message = { role: string; content: string | readonly Part[] };
type Entries = {
  entries(
    options: { order: "descending" },
    limit: number,
    cursor: Cursor | undefined,
    context: Context,
  ): Promise<{ items: readonly { model?: readonly Message[] }[]; next?: Cursor }>;
};

/** What a reader sees of a conversation: what came in (`input`), and what its manager said when it stopped for good. */
export type Said = { from: "input" | "manager"; text: string };

/** A page of the exchange, newest first, and the `page` that reads the one before it. */
export type Exchange = { messages: Said[]; next?: string };

/** The message as a reader sees it: an input, or an answer that calls no tool. Anything else is working. */
function said(message: Message | undefined): Said | undefined {
  if (message?.role !== "user" && message?.role !== "assistant") return undefined;
  const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  if (parts.some((part) => part.type === "toolCall")) return undefined;
  // An input reads as what was said: its `[from]` line is who said it.
  const text = parts
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("")
    .replace(/^\[[^\]]+\]\n/, "");
  return text ? { from: message.role === "user" ? "input" : "manager", text } : undefined;
}

/** Walks a conversation's entries newest first, a page at a time. A page holds the messages of `limit` entries. */
async function* pages(conversation: Entries, limit: number, from: Cursor | undefined, context: Context) {
  let cursor = from;
  do {
    const page = await conversation.entries({ order: "descending" }, limit, cursor, context);
    yield { messages: page.items.flatMap(({ model }) => said(model?.[0]) ?? []), next: page.next };
    cursor = page.next;
  } while (cursor);
}

const encode = (cursor: Cursor) => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const decode = (page: string): Cursor => JSON.parse(Buffer.from(page, "base64url").toString());

/** The exchange newest first, `limit` entries at a time, from `page` on. Pages with nothing to read are skipped. */
export async function readExchange(
  conversation: Entries,
  { limit = 20, page }: { limit?: number; page?: string },
  context: Context,
): Promise<Exchange> {
  const empty: Exchange = { messages: [] };
  for await (const { messages, next } of pages(conversation, limit, page ? decode(page) : undefined, context)) {
    if (messages.length > 0 || !next) return { messages, next: next && encode(next) };
  }
  return empty;
}

/** The manager's latest final answer, or null. */
export async function latestAnswer(conversation: Entries, context: Context): Promise<string | null> {
  for await (const { messages } of pages(conversation, 50, undefined, context)) {
    const answer = messages.find(({ from }) => from === "manager");
    if (answer) return answer.text;
  }
  return null;
}

/** A conversation's entries up to `last`, newest first, through Pi Durable's cursors. */
async function* entriesTo(conversation: Conversation, last: EntryId, context: Context): AsyncGenerator<EntryRecord> {
  let cursor: Cursor | undefined;
  do {
    const page = await conversation.entries({ maxEntryId: last }, 100, cursor, context);
    yield* page.items;
    cursor = page.next;
  } while (cursor);
}

/**
 * A manager's or worker's conversation now, then after every change: Pi Durable's own live window, the messages
 * before it, read again only when the window moves on, and its inputs queued now. `answerer` names who its answers are
 * from. `pending` watches Board's pending inputs for a manager; workers only have their own inbox. A legacy room with
 * no pending-inputs document is read by snapshot, so its live pending updates can be missed; the document is not
 * created here.
 */
export async function* watchTranscript(
  harness: Harness,
  id: ConversationId,
  answerer: string,
  signal: AbortSignal,
  { pending }: { pending: boolean },
): AsyncGenerator<Transcript> {
  const conversation = await harness.conversation(id, BACKGROUND_CONTEXT);
  if (!conversation) throw new Error(`Conversation ${id} doesn't exist.`);
  const watch = await conversation.watch(BACKGROUND_CONTEXT);
  const pendingWatch = pending ? await harness.watchDoc(PendingInputs, id, BACKGROUND_CONTEXT) : undefined;
  let before: EntryId | undefined;
  let earlier: TranscriptMessage[] = [];
  const read = async (): Promise<Transcript> => {
    const view = watch.value;
    const pendingItems = pendingWatch?.value.items;
    if (view.before !== before) {
      before = view.before;
      earlier = [];
      if (before !== undefined)
        for await (const entry of entriesTo(conversation, before, BACKGROUND_CONTEXT)) {
          const message = messageOf(entry, answerer);
          if (message) earlier.unshift(message);
        }
    }
    const inbox = view.docs["pi.inbox"] as InboxState | undefined;
    const queued = pending
      ? queuedInputs(
          inbox,
          pendingWatch ? pendingItems : (await harness.snapshot(PendingInputs, id, BACKGROUND_CONTEXT))?.items,
        )
      : queuedInputs(inbox);
    return { view, earlier, queued };
  };
  yield* observe(pendingWatch ? [watch, pendingWatch] : [watch], read, signal);
}
