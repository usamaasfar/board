import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  CompactionEntry,
  type Conversation,
  type ConversationId,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Harness,
} from "@earendil-works/pi-durable";
import { type Message, MessageEntry, messageOf, type Transcript } from "../../shared/transcript.ts";
import { observe } from "../observation.ts";
import { fromSession, openConversation, type Room, sessionLabel, type Who } from "../state.ts";
import { imagesOf, sharedImages } from "./images.ts";

/** A message of a conversation with its images: those it carried, or those its run shared before it answered. */
export type Said = Message & { final: boolean; images: ImageContent[] };

/** One page of history, oldest first, and whether older items remain. */
export type HistoryPage<T> = { items: T[]; older: boolean };

/**
 * The latest final answer of a manager or session; `newer` when an active input came after it;
 * `failed` when the latest run ended in an error instead. Never a partial output.
 */
export type Latest = { answer?: Said; newer: boolean; failed?: string };

/** An item of a session's record: what it was sent, what it said and called, a tool's result, or a compaction. */
export type RecordItem =
  | { kind: "message"; message: Message; images: ImageContent[] }
  | { kind: "turn"; text: string[]; calls: { name: string; arguments: unknown }[]; failure?: string }
  | { kind: "result"; tool: string; failed: boolean; shared: boolean; output: string; images: ImageContent[] }
  | { kind: "compaction" };

/**
 * What managers and sessions said, read from their conversations: the room's exchange with the coding agent, a
 * participant's latest answer and its record, page by page, and its conversation live. What counts as an answer or an
 * item, and which images go with it, is decided here; presenting them is the reader's.
 */
export class History {
  constructor(private readonly harness: Harness) {}

  /**
   * The room's exchange with the coding agent: its messages, the manager's answers and the Board's notes, each with
   * its images. Sessions' reports to the manager aren't part of it.
   */
  async exchange(room: Room, page: number, limit: number): Promise<HistoryPage<Said>> {
    const handle = await openConversation(this.harness, room.conversation);
    const found = await this.page(handle, page, limit, (entry) => {
      const item = said(entry, "manager");
      return item && !fromSession(item.from) ? { entry: entry.id, item } : undefined;
    });
    const items = await Promise.all(found.items.map(({ entry, item }) => this.withShares(handle, entry, item)));
    return { items, older: found.older };
  }

  async latest(who: Who): Promise<Latest> {
    const answerer = who.session ? sessionLabel(who.session) : "manager";
    const handle = await openConversation(this.harness, conversationOf(who));
    const latest: Latest = { newer: false };
    for await (const entry of entries(handle, {})) {
      if (MessageEntry.is(entry)) latest.newer = true;
      if (!AssistantEntry.is(entry)) continue;
      const item = said(entry, answerer);
      if (!item) continue;
      if (item.final) return { ...latest, answer: await this.withShares(handle, entry.id, item) };
      latest.failed ??= item.text;
    }
    return latest;
  }

  /** A manager's or session's record: the messages it got, what it said and called, and its tools' results. */
  async record(who: Who, page: number, limit: number): Promise<HistoryPage<RecordItem>> {
    const answerer = who.session ? sessionLabel(who.session) : "manager";
    const handle = await openConversation(this.harness, conversationOf(who));
    return this.page(handle, page, limit, (entry) => recordItem(entry, answerer));
  }

  /** The final answer `entry` of `conversation`, with the images its run shared, read under `context`. */
  async answer(
    conversation: ConversationId,
    entry: EntryId,
    context: Context,
  ): Promise<{ text?: string; images: ImageContent[] }> {
    const handle = await openConversation(this.harness, conversation);
    const found = (await handle.entries({ minEntryId: entry, maxEntryId: entry }, 1, undefined, context)).items[0];
    return { text: found && messageOf(found)?.text, images: await shares(handle, entry, context) };
  }

  /**
   * A manager's or session's conversation now, then after every change: Pi Durable's own window, and the messages
   * before it, read again only when the window moves on.
   */
  async *watch(who: Who, signal: AbortSignal): AsyncGenerator<Transcript> {
    const answerer = who.session ? sessionLabel(who.session) : "manager";
    const handle = await openConversation(this.harness, conversationOf(who));
    const watch = await handle.watch(BACKGROUND_CONTEXT);
    let before: EntryId | undefined;
    let earlier: Message[] = [];
    const read = async (): Promise<Transcript> => {
      const view = watch.value;
      if (view.before !== before) {
        before = view.before;
        earlier = before === undefined ? [] : await messagesTo(handle, before, answerer);
      }
      return { view, earlier };
    };
    yield* observe([watch], read, signal);
  }

  /** A final answer with the images its run shared before it, then its own; anything else as it is. */
  private async withShares(handle: Conversation, entry: EntryId, item: Said): Promise<Said> {
    if (!item.final) return item;
    return { ...item, images: [...(await shares(handle, entry, BACKGROUND_CONTEXT)), ...item.images] };
  }

  /**
   * One page of a conversation's history: page 1 the newest `limit` items, page 2 the ones before them, each page
   * oldest first, and whether older items remain. `pick` makes an entry an item, or skips it. Reads through Pi
   * Durable's own cursors and stops once the page and what's older are known.
   */
  private async page<T>(
    handle: Conversation,
    page: number,
    limit: number,
    pick: (entry: EntryRecord) => T | undefined,
  ): Promise<HistoryPage<T>> {
    const skip = (page - 1) * limit;
    const items: T[] = [];
    for await (const entry of entries(handle, {})) {
      const item = pick(entry);
      if (item === undefined) continue;
      if (items.length === skip + limit) return { items: items.slice(skip).reverse(), older: true };
      items.push(item);
    }
    return { items: items.slice(skip).reverse(), older: false };
  }
}

const conversationOf = (who: Who) => who.session?.conversation ?? who.room.conversation;

/** A conversation's entries in `range`, newest first, through Pi Durable's cursors. */
async function* entries(
  handle: Conversation,
  range: { maxEntryId?: EntryId },
  context: Context = BACKGROUND_CONTEXT,
): AsyncGenerator<EntryRecord> {
  let cursor: Cursor | undefined;
  do {
    const found = await handle.entries(range, 100, cursor, context);
    yield* found.items;
    cursor = found.next;
  } while (cursor);
}

/** A conversation's messages up to entry `last`, oldest first. */
async function messagesTo(handle: Conversation, last: EntryId, answerer: string): Promise<Message[]> {
  const found: Message[] = [];
  for await (const entry of entries(handle, { maxEntryId: last })) {
    const message = messageOf(entry, answerer);
    if (message) found.push(message);
  }
  return found.reverse();
}

/**
 * The images `share_image` returned in the run that final answer `entry` ended: they come after the answer that ended
 * the run before. Inputs steered into the run may come between them and the answer.
 */
async function shares(handle: Conversation, entry: EntryId, context: Context): Promise<ImageContent[]> {
  const images: ImageContent[] = [];
  for await (const earlier of entries(handle, { maxEntryId: entry }, context)) {
    if (earlier.id === entry) continue;
    const message = earlier.model?.[0];
    if (AssistantEntry.is(earlier) && message?.role === "assistant" && message.stopReason !== "toolUse") break;
    images.unshift(...sharedImages(earlier));
  }
  return images;
}

/** An entry as a message from someone, with the images it carried; `final` when it's an answer that ended a run. */
function said(entry: EntryRecord, answerer: string): Said | undefined {
  const message = messageOf(entry, answerer);
  if (!message) return undefined;
  const model = entry.model?.[0];
  const final = AssistantEntry.is(entry) && model?.role === "assistant" && model.stopReason === "stop";
  return { ...message, final, images: imagesOf(entry) };
}

/** An entry as an item of a record, or nothing to show: thinking never is. */
function recordItem(entry: EntryRecord, answerer: string): RecordItem | undefined {
  if (CompactionEntry.is(entry)) return { kind: "compaction" };
  const message = entry.model?.[0];
  if (message?.role === "assistant") {
    const text = message.content.flatMap((part) =>
      part.type === "text" && part.text.trim() ? [part.text.trim()] : [],
    );
    const calls = message.content.flatMap((part) =>
      part.type === "toolCall" ? [{ name: part.name, arguments: part.arguments }] : [],
    );
    const failure =
      message.stopReason === "error" || message.stopReason === "aborted"
        ? (message.errorMessage ?? message.stopReason)
        : undefined;
    if (!text.length && !calls.length && failure === undefined) return undefined;
    return { kind: "turn", text, calls, ...(failure !== undefined && { failure }) };
  }
  if (message?.role === "toolResult")
    return {
      kind: "result",
      tool: message.toolName,
      failed: message.isError,
      shared: sharedImages(entry).length > 0,
      output: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
      images: imagesOf(entry),
    };
  const input = messageOf(entry, answerer);
  return input && { kind: "message", message: input, images: imagesOf(entry) };
}
