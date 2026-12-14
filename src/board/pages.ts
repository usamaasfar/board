import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, defineEntry, type EntryId, type Harness } from "@earendil-works/pi-durable";
import { PAGE_PATH, type PageContent, type PageView, pageMeta } from "../shared/pages.ts";
import { observe } from "./observation.ts";
import { BoardError, copy, StateDoc } from "./state.ts";

const context = BACKGROUND_CONTEXT;
const LegacyEntry = defineEntry<{ text: string | null; by: string; at: number }>("board.page");
type PageRecord = PageView & PageContent & { token: string };
export const PagesDoc = defineDoc<{ pages: PageRecord[] }>({
  kind: "board.pages",
  version: 1,
  scope: "session",
  initial: () => ({ pages: [] }),
  checkpointWhen: () => true,
});

/** Whether `scopes` (the manager's `pages`) cover `path`: a path covers the pages under it, `*` every page. */
export function canWrite(scopes: string[], path: string): boolean {
  return scopes.some((scope) => scope === "*" || path === scope || path.startsWith(`${scope}/`));
}

/** Import exactly the live legacy index, atomically removing it only after all entries validate. */
export async function migratePages(harness: Harness): Promise<void> {
  await harness.commit(async (tx) => {
    const state = await tx.doc(StateDoc);
    const pages = await tx.doc(PagesDoc);
    for (const old of state.pages ?? []) {
      if (old.deleted) continue;
      const entry = await tx.entry(LegacyEntry, old.version as EntryId);
      if (
        !entry ||
        entry.conversationId !== old.conversation ||
        typeof entry.data.text !== "string" ||
        typeof entry.data.by !== "string" ||
        typeof entry.data.at !== "number"
      )
        throw new Error(`Invalid legacy page ${old.path}.`);
      pages.pages.push({
        path: old.path,
        ...pageMeta(old.path, entry.data.text),
        text: entry.data.text,
        by: entry.data.by,
        at: entry.data.at,
        token: crypto.randomUUID(),
      });
    }
    delete state.pages;
  }, context);
}

export class Pages {
  constructor(private readonly harness: Harness) {}

  async list(): Promise<PageView[]> {
    const doc = await this.harness.snapshot(PagesDoc, context);
    return (doc?.pages ?? []).map(view);
  }

  async read(path: string): Promise<PageContent & { token: string }> {
    const page = (await this.harness.snapshot(PagesDoc, context))?.pages.find((p) => p.path === path);
    if (!page) throw new BoardError(`No page "${path}". page_list shows the pages.`);
    return { text: page.text, by: page.by, at: page.at, token: page.token };
  }

  async write(by: string, path: string, text: string, expected?: string): Promise<PageRecord> {
    if (!PAGE_PATH.test(path))
      throw new BoardError(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
    return this.harness.commit(async (tx) => {
      const doc = await tx.doc(PagesDoc);
      const index = doc.pages.findIndex((page) => page.path === path);
      if (expected !== undefined && (index < 0 || doc.pages[index]?.token !== expected))
        throw new BoardError(`${path} changed since you read it. Read it again, then write.`);
      const page = { path, ...pageMeta(path, text), text, by, at: Date.now(), token: crypto.randomUUID() };
      if (index < 0) doc.pages.push(page);
      else doc.pages[index] = page;
      doc.pages.sort((a, b) => a.path.localeCompare(b.path));
      return copy(page);
    }, context);
  }

  async delete(path: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(PagesDoc);
      const index = doc.pages.findIndex((page) => page.path === path);
      if (index < 0) throw new BoardError(`No page "${path}".`);
      doc.pages.splice(index, 1);
    }, context);
  }

  async search(query: string): Promise<PageView[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const doc = await this.harness.snapshot(PagesDoc, context);
    return (doc?.pages ?? [])
      .filter((page) => words.every((word) => `${page.path}\n${page.title}\n${page.text}`.toLowerCase().includes(word)))
      .map(view);
  }

  async *watch(path: string, signal: AbortSignal): AsyncGenerator<PageContent | null> {
    const watch = await this.harness.watchDoc(PagesDoc, context);
    if (!watch) throw new Error("The Board has no pages document.");
    yield* observe(
      [watch],
      () => {
        const page = watch.value.pages.find((p) => p.path === path);
        return page ? { text: page.text, by: page.by, at: page.at } : null;
      },
      signal,
    );
  }
}

/** Only public metadata is sent in listings and the overview. */
function view({ path, title, name, description }: PageRecord): PageView {
  return { path, title, ...(name && { name }), ...(description && { description }) };
}
