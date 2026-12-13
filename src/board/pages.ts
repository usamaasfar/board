import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryId } from "@earendil-works/pi-durable";
import { PAGE_PATH, pageMeta } from "../pages.ts";
import type { PageVersion, PageView } from "../types.ts";
import type { Board } from "./board.ts";
import { Changes } from "./changes.ts";
import { BoardError, copy, PageEntry, type PageRecord, StateDoc } from "./state.ts";

const context = BACKGROUND_CONTEXT;

/** A version as history lists it: who wrote it and when, and its size, or that it deleted the page. */
export type PageChange = { version: number; by: string; at: number; size?: number; deleted: boolean };

/**
 * The Board's pages: shared Markdown by path, folders implicit. Each page is a conversation whose entries are its
 * versions, so a version is an entry's id, and content, author and time are stored once, in the entry. The state
 * document indexes paths with their latest version and title. Deleting appends a deletion: the page leaves listings
 * and search, its history stays, and writing its path again continues that history.
 */
export class Pages {
  constructor(private readonly board: Board) {}

  /** Pages that aren't deleted, by path. */
  async list(): Promise<PageView[]> {
    return (await this.board.state()).pages
      .filter((page) => !page.deleted)
      .map(({ path, title, name, description, version }) => ({ path, title, name, description, version }));
  }

  /** A page's version, the latest by default. A deleted page reads only by an earlier version. */
  async read(path: string, version?: number): Promise<PageVersion & { latest: number }> {
    const page = await this.record(path);
    if (version === undefined && page.deleted)
      throw new BoardError(`${path} was deleted. page_history lists its versions.`);
    const at = version ?? page.version;
    const conversation = await this.board.conversation(page.conversation);
    const query = { minEntryId: at as EntryId, maxEntryId: at as EntryId };
    const entry = (await conversation.entries(query, 1, undefined, context)).items[0];
    if (!entry || !PageEntry.is(entry)) throw new BoardError(`${path} has no version ${at}. page_history lists them.`);
    if (entry.data.text === null) throw new BoardError(`Version ${at} of ${path} is its deletion.`);
    return { version: at, text: entry.data.text, by: entry.data.by, at: entry.data.at, latest: page.version };
  }

  /**
   * Saves `text` as the page's new version, as `by`, creating it. With `expected`, only when the page's latest version
   * is still that one, checked in the same commit: otherwise the caller reads it again.
   */
  async write(by: string, path: string, text: string, expected?: number): Promise<PageRecord> {
    if (!PAGE_PATH.test(path))
      throw new BoardError(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
    return this.board.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      let page = state.pages.find((known) => known.path === path);
      if (expected !== undefined && page?.version !== expected)
        throw new BoardError(
          page
            ? `${path} changed since version ${expected}: it's at version ${page.version}. Read it again, then write.`
            : `${path} doesn't exist, so it has no version ${expected}.`,
        );
      if (!page) {
        const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
        state.pages.push({ path, conversation: conversation.id, version: 0, title: path });
        state.pages.sort((a, b) => a.path.localeCompare(b.path));
        // Changes are recorded on the draft: take the page from the draft array.
        page = state.pages.find((known) => known.path === path) as PageRecord;
      }
      const entry = await tx.appendEntry(PageEntry, page.conversation, {
        data: { text, by, at: Date.now() },
      });
      // Frontmatter fields go when an edit drops them.
      delete page.name;
      delete page.description;
      delete page.deleted;
      Object.assign(page, pageMeta(path, text), { version: entry.id });
      return copy(page);
    }, context);
  }

  /** Deletes the page, as `by`: a version that says so. */
  async delete(by: string, path: string): Promise<PageRecord> {
    return this.board.harness.commit(async (tx) => {
      const page = (await tx.doc(StateDoc)).pages.find((known) => known.path === path && !known.deleted);
      if (!page) throw new BoardError(`No page "${path}".`);
      const entry = await tx.appendEntry(PageEntry, page.conversation, {
        data: { text: null, by, at: Date.now() },
      });
      page.version = entry.id;
      page.deleted = true;
      return copy(page);
    }, context);
  }

  /** Every version of the page, newest first, its deletions included. */
  async history(path: string): Promise<PageChange[]> {
    const page = await this.record(path);
    const conversation = await this.board.conversation(page.conversation);
    const changes: PageChange[] = [];
    let cursor: Parameters<typeof conversation.entries>[2];
    do {
      const found = await conversation.entries({}, 200, cursor, context);
      for (const entry of found.items) {
        if (!PageEntry.is(entry)) continue;
        const { text, by, at } = entry.data;
        changes.push({
          version: entry.id,
          by,
          at,
          ...(text !== null && { size: text.length }),
          deleted: text === null,
        });
      }
      cursor = found.next;
    } while (cursor);
    return changes;
  }

  /** Pages where every word of `query` is in the path, title or text; deleted ones aren't. */
  async search(query: string): Promise<PageView[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found: PageView[] = [];
    for (const page of await this.list()) {
      const { text } = await this.read(page.path);
      const haystack = `${page.path}\n${page.title}\n${text}`.toLowerCase();
      if (words.every((word) => haystack.includes(word))) found.push(page);
    }
    return found;
  }

  /** The page's latest version now, then after every change; a deletion ends nothing, it shows as `null` text. */
  async *watch(path: string, signal: AbortSignal): AsyncGenerator<PageVersion | undefined> {
    const page = await this.record(path);
    const watch = await (await this.board.conversation(page.conversation)).watch(context, { min: 1, max: 2 });
    const changed = new Changes(signal);
    watch.start(async () => changed.mark());
    void watch.closed.then(() => changed.end());
    try {
      do {
        const entry = watch.value.entries.filter(PageEntry.is).at(-1);
        yield entry && entry.data.text !== null
          ? { version: entry.id, text: entry.data.text, by: entry.data.by, at: entry.data.at }
          : undefined;
      } while (await changed.next());
    } finally {
      await watch.stop();
    }
  }

  private async record(path: string): Promise<PageRecord> {
    const page = (await this.board.state()).pages.find((page) => page.path === path);
    if (!page) throw new BoardError(`No page "${path}". page_list shows the pages.`);
    return page;
  }
}
