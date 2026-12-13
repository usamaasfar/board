import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Cursor, defineEntry, type EntryId, type Harness } from "@earendil-works/pi-durable";
import { PAGE_PATH, type PageVersion, type PageView, pageMeta } from "../shared/pages.ts";
import { observe } from "./observation.ts";
import { BoardError, copy, openConversation, type PageRecord, readState, type State, StateDoc } from "./state.ts";

const context = BACKGROUND_CONTEXT;

/** A page version: its text, or `null` for a deletion; who wrote it (`coding agent`, `#3 manager`) and when. */
const PageEntry = defineEntry<{ text: string | null; by: string; at: number }>("board.page");

/** A version as history lists it: who wrote it and when, and its size, or that it deleted the page. */
export type PageChange = { version: number; by: string; at: number; size?: number; deleted: boolean };

/** Whether `scopes` (the manager's `pages`) cover `path`: a path covers the pages under it, `*` every page. */
export function canWrite(scopes: string[], path: string): boolean {
  return scopes.some((scope) => scope === "*" || path === scope || path.startsWith(`${scope}/`));
}

/** The pages listings show: every one but the deleted, by path. */
export function listed(state: Pick<State, "pages">): PageView[] {
  return state.pages
    .filter((page) => !page.deleted)
    .map(({ path, title, name, description, version }) => ({ path, title, name, description, version }));
}

/**
 * The Board's pages: shared Markdown by path, folders implicit. Each page is a conversation whose entries are its
 * versions, so a version is an entry's id, and content, author and time are stored once, in the entry. The state
 * document indexes paths with their latest version and title. Deleting appends a deletion: the page leaves listings
 * and search, its history stays, and writing its path again continues that history.
 */
export class Pages {
  constructor(private readonly harness: Harness) {}

  async list(): Promise<PageView[]> {
    return listed(await readState(this.harness));
  }

  /** A page's version, the latest by default, with the latest's id. A deleted page reads only by an earlier version. */
  async read(path: string, version?: number): Promise<PageVersion & { latest: number }> {
    const page = await this.record(path);
    if (version === undefined && page.deleted)
      throw new BoardError(`${path} was deleted. page_history lists its versions.`);
    const at = version ?? page.version;
    const conversation = await openConversation(this.harness, page.conversation);
    // A version is the id of the entry that holds it.
    const query = { minEntryId: at as EntryId, maxEntryId: at as EntryId };
    const entry = (await conversation.entries(query, 1, undefined, context)).items[0];
    if (!PageEntry.is(entry)) throw new BoardError(`${path} has no version ${at}. page_history lists them.`);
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
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      if (expected !== undefined) {
        const latest = state.pages.find((known) => known.path === path)?.version;
        if (latest !== expected)
          throw new BoardError(
            latest === undefined
              ? `${path} doesn't exist, so it has no version ${expected}.`
              : `${path} changed since version ${expected}: it's at version ${latest}. Read it again, then write.`,
          );
      }
      if (!state.pages.some((known) => known.path === path)) {
        const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
        state.pages.push({ path, conversation: conversation.id, version: 0, title: path });
        state.pages.sort((a, b) => a.path.localeCompare(b.path));
      }
      // Changes are recorded on the draft: the page is taken from the draft array, after any push.
      const page = state.pages.find((known) => known.path === path);
      if (!page) throw new Error(`${path} wasn't added.`);
      const entry = await tx.appendEntry(PageEntry, page.conversation, { data: { text, by, at: Date.now() } });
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
    return this.harness.commit(async (tx) => {
      const page = (await tx.doc(StateDoc)).pages.find((known) => known.path === path && !known.deleted);
      if (!page) throw new BoardError(`No page "${path}".`);
      const entry = await tx.appendEntry(PageEntry, page.conversation, { data: { text: null, by, at: Date.now() } });
      page.version = entry.id;
      page.deleted = true;
      return copy(page);
    }, context);
  }

  /** Every version of the page, newest first, its deletions included. */
  async history(path: string): Promise<PageChange[]> {
    const conversation = await openConversation(this.harness, (await this.record(path)).conversation);
    const changes: PageChange[] = [];
    let cursor: Cursor | undefined;
    do {
      const found = await conversation.entries({}, 200, cursor, context);
      for (const entry of found.items.filter(PageEntry.is)) {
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

  /** The page's latest version now, then after every change; a deletion ends nothing, it shows as null. */
  async *watch(path: string, signal: AbortSignal): AsyncGenerator<PageVersion | null> {
    const watch = await (await openConversation(this.harness, (await this.record(path)).conversation)).watch(context, {
      min: 1,
      max: 2,
    });
    yield* observe(
      [watch],
      () => {
        const entry = watch.value.entries.filter(PageEntry.is).at(-1);
        return entry && entry.data.text !== null
          ? { version: entry.id, text: entry.data.text, by: entry.data.by, at: entry.data.at }
          : null;
      },
      signal,
    );
  }

  private async record(path: string): Promise<PageRecord> {
    const page = (await readState(this.harness)).pages.find((page) => page.path === path);
    if (!page) throw new BoardError(`No page "${path}". page_list shows the pages.`);
    return page;
  }
}
