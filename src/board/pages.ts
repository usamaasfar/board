import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type { Worker } from "../config/schema.ts";
import { PAGE_PATH, type PageContent, type PageView, pageMeta } from "../shared/pages.ts";
import { Changes } from "./changes.ts";
import { observe } from "./observation.ts";

export type Page = { path: string; content: string; token: string; createdAt: number; updatedAt: number };

/** A page as listed: its title, and the name and description a skill's frontmatter gives it. */
const entry = ({ path, content }: Pick<Page, "path" | "content">): PageView => ({
  path,
  ...pageMeta(path, content),
});

const fields = "path, content, token, created_at AS createdAt, updated_at AS updatedAt";

/** Role grants are additive; a removed role fails closed. */
export function canPage(role: Worker | undefined, path: string, access: "read" | "write"): boolean {
  if (!role) return false;
  if (role.pages === undefined) return access === "read";
  return Object.entries(role.pages).some(
    ([prefix, grant]) => (path === prefix || path.startsWith(`${prefix}/`)) && (access === "read" || grant === "write"),
  );
}

export class RolePages {
  constructor(
    private readonly pages: Pages,
    private readonly current: () => Worker | undefined,
  ) {}

  canRead(path: string): boolean {
    return canPage(this.current(), path, "read");
  }
  canWrite(path: string): boolean {
    return canPage(this.current(), path, "write");
  }
  paths(): string[] {
    return this.pages.paths((path) => this.canRead(path));
  }
  list(): PageView[] {
    return this.pages.list((path) => this.canRead(path));
  }
  search(query: string): PageView[] {
    return this.pages.search(query, (path) => this.canRead(path));
  }
  read(path: string): Page {
    if (!this.canRead(path)) throw new Error(`No page "${path}". page_list shows the pages.`);
    return this.pages.read(path);
  }
  write(path: string, content: string, token?: string): Page {
    if (!this.canWrite(path)) throw new Error(`Cannot write page "${path}".`);
    return this.pages.write(path, content, token);
  }
}

export class Pages {
  readonly changes = new Changes();

  constructor(private readonly db: Database) {}

  forRole(current: () => Worker | undefined): RolePages {
    return new RolePages(this, current);
  }

  paths(allow: (path: string) => boolean = () => true): string[] {
    return this.db
      .query<{ path: string }, []>("SELECT path FROM pages ORDER BY path")
      .all()
      .map(({ path }) => path)
      .filter(allow);
  }

  list(allow: (path: string) => boolean = () => true): PageView[] {
    return this.db
      .query<Pick<Page, "path" | "content">, []>("SELECT path, content FROM pages ORDER BY path")
      .all()
      .filter(({ path }) => allow(path))
      .map(entry);
  }

  read(path: string): Page {
    const page = this.db.query<Page, [string]>(`SELECT ${fields} FROM pages WHERE path = ?`).get(path);
    if (!page) throw new Error(`No page "${path}". page_list shows the pages.`);
    return page;
  }

  /** Writes the page. With `token`, only if the page is still as it was when that token was read. */
  write(path: string, content: string, token?: string): Page {
    if (!PAGE_PATH.test(path))
      throw new Error(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
    if (
      token !== undefined &&
      this.db.query<Page, [string]>("SELECT token FROM pages WHERE path = ?").get(path)?.token !== token
    )
      throw new Error(`"${path}" changed since you read it. Read it again, then write.`);

    const page = this.db
      .query<Page, [string, string, string, number]>(
        `INSERT INTO pages (path, content, token, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT (path) DO UPDATE SET content = excluded.content, token = excluded.token, updated_at = excluded.updated_at
         RETURNING ${fields}`,
      )
      .get(path, content, randomUUID(), Date.now());
    if (!page) throw new Error("Page write returned no row.");
    this.changes.notify();
    return page;
  }

  delete(path: string): void {
    const { changes } = this.db.query<never, [string]>("DELETE FROM pages WHERE path = ?").run(path);
    if (!changes) throw new Error(`No page "${path}".`);
    this.changes.notify();
  }

  /** A page's text and last edit time; authors are not stored. */
  content(path: string): PageContent | null {
    const page = this.db.query<Page, [string]>(`SELECT ${fields} FROM pages WHERE path = ?`).get(path);
    return page && { text: page.content, at: page.updatedAt };
  }

  /** A page now, then after each change of any page; null once it's deleted. */
  watch(path: string, signal: AbortSignal): AsyncGenerator<PageContent | null> {
    return observe([(changed) => this.changes.watch(changed)], () => this.content(path), signal);
  }

  search(query: string, allow: (path: string) => boolean = () => true): PageView[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.list(allow);
    return this.db
      .query<Pick<Page, "path" | "content">, []>("SELECT path, content FROM pages ORDER BY path")
      .all()
      .filter(({ path, content }) => {
        if (!allow(path)) return false;
        const haystack = `${path}\n${content}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      })
      .map(entry);
  }
}
