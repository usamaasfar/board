import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Harness,
  type InboxState,
  StorageRequestError,
} from "@earendil-works/pi-durable";
import {
  type Message as TranscriptMessage,
  messageOf,
  queuedInputs,
  type Transcript,
} from "../../shared/transcript.ts";
import { observe } from "../observation.ts";
import { PendingInputs } from "./inputs.ts";

type Part = { type: string; text?: string };
type Message = { role: string; content: string | readonly Part[]; stopReason?: string };
type EntryLike = { id: EntryId; model?: readonly Message[] };
type Entries = {
  id: ConversationId;
  entries(
    options: { order: "descending" },
    limit: number,
    cursor: Cursor | undefined,
    context: Context,
  ): Promise<{ items: readonly EntryLike[]; next?: Cursor }>;
};

/** What a reader sees of a conversation: what came in (`input`), and what its manager said when it stopped for good. */
export type Said = { from: "input" | "manager"; text: string };

/** A page of the exchange, newest first, and the `page` that reads the one before it. */
export type Exchange = { messages: Said[]; next?: string };

/** A final manager answer and the entry that holds it. */
type Answer = { text: string; entry: EntryId };

/** A final manager answer's text (possibly empty), or undefined when the message is not a final answer. */
function finalText(message: Message | undefined): string | undefined {
  if (message?.role !== "assistant") return undefined;
  if (
    message.stopReason === "error" ||
    message.stopReason === "aborted" ||
    message.stopReason === "pending" ||
    message.stopReason === "deferred"
  )
    return undefined;
  const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  if (parts.some((part) => part.type === "toolCall")) return undefined;
  return parts.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

/**
 * The message as a reader sees it: an input, or a manager's final answer that calls no tool. Error and aborted
 * assistant messages (including an interrupted partial) and empty answers are omitted. Anything else is working.
 */
function said(message: Message | undefined): Said | undefined {
  if (message?.role === "assistant") {
    const text = finalText(message);
    return text ? { from: "manager", text } : undefined;
  }
  if (message?.role !== "user") return undefined;
  const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  // An input reads as what was said: its `[from]` line is who said it.
  const text = parts
    .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
    .join("")
    .replace(/^\[[^\]]+\]\n/, "");
  return text ? { from: "input", text } : undefined;
}

/** Walks a conversation's entries newest first, a page at a time. A page holds `limit` entries. */
async function* pages(conversation: Entries, limit: number, from: Cursor | undefined, context: Context) {
  let cursor = from;
  do {
    const page = await conversation.entries({ order: "descending" }, limit, cursor, context);
    yield { entries: page.items, next: page.next };
    cursor = page.next;
  } while (cursor);
}

const messagesOf = (entries: readonly EntryLike[]): Said[] => entries.flatMap((entry) => said(entry.model?.[0]) ?? []);

/** Refusal for a `page` that didn't come from this conversation's `room_read`: another room's, a worker's, or junk. */
const BAD_PAGE = "That isn't a page cursor from this exchange. Omit page to read the newest exchange.";

/** A page cursor, tied to the conversation it was read from so another room's cursor can't be used here. */
const encode = (conversation: ConversationId, cursor: Cursor) =>
  Buffer.from(JSON.stringify({ conversation, cursor })).toString("base64url");

function decode(conversation: ConversationId, page: string): Cursor {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(page, "base64url").toString());
  } catch (error) {
    throw new Error(BAD_PAGE, { cause: error });
  }
  const wrapped = value as { conversation?: unknown; cursor?: unknown } | null;
  if (typeof wrapped !== "object" || wrapped === null || typeof wrapped.cursor !== "object" || wrapped.cursor === null)
    throw new Error(BAD_PAGE);
  if (wrapped.conversation !== conversation) throw new Error(BAD_PAGE);
  return wrapped.cursor as Cursor;
}

/** The exchange newest first, `limit` entries at a time, from `page` on. Pages with nothing to read are skipped. */
export async function readExchange(
  conversation: Entries,
  { limit = 20, page }: { limit?: number; page?: string },
  context: Context,
): Promise<Exchange> {
  const empty: Exchange = { messages: [] };
  const from = page === undefined ? undefined : decode(conversation.id, page);
  try {
    for await (const { entries, next } of pages(conversation, limit, from, context)) {
      const messages = messagesOf(entries);
      if (messages.length > 0 || !next) return { messages, next: next && encode(conversation.id, next) };
    }
  } catch (error) {
    // Pi Durable refuses a cursor it didn't mint for this conversation, such as a crafted or outdated one.
    if (page !== undefined && error instanceof StorageRequestError) throw new Error(BAD_PAGE, { cause: error });
    throw error;
  }
  return empty;
}

/** The manager's latest final answer and its entry, including an empty final, or null when none exists. */
export async function latestAnswer(conversation: Entries, context: Context): Promise<Answer | null> {
  for await (const { entries } of pages(conversation, 50, undefined, context)) {
    for (const entry of entries) {
      const text = finalText(entry.model?.[0]);
      if (text !== undefined) return { text, entry: entry.id };
    }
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
