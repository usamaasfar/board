/** Pages' rules, shared by the server, the CLI and the TUI: paths, write access, titles, links, levels and skills. */
import type { Agent, Page } from "./contract/index.ts";

const SEGMENT = "[a-z0-9][a-z0-9-]*";

/** `design/product`: lowercase segments joined by `/`. */
export const PAGE_PATH = new RegExp(`^${SEGMENT}(/${SEGMENT})*$`);

/** A key of an agent's `pages`: a path, which covers the pages under it, or `*` for every page. */
export const PAGE_SCOPE = new RegExp(`^(\\*|${SEGMENT}(/${SEGMENT})*)$`);

/** The extension only agents with `skills` get: the skill tool. */
export const SKILLS_EXTENSION = "board-skills";

/** Skills are the pages under this one: `skills/react`. */
export const SKILLS = "skills";

/** Whether `agent` may write the page at `path`: a path in its `pages` covers it, or `*` does. Every agent reads all. */
export function canWrite(agent: Pick<Agent, "pages"> | undefined, path: string): boolean {
  return Object.keys(agent?.pages ?? {}).some(
    (scope) => scope === "*" || path === scope || path.startsWith(`${scope}/`),
  );
}

/** The pages `text` links to with `[[path]]`, in order, once each. Links are only text: nothing stores them. */
export function linksOf(text: string): string[] {
  const paths = [...text.matchAll(/\[\[([^\]\s]+)\]\]/g)].map((match) => match[1] ?? "");
  return [...new Set(paths.filter((path) => PAGE_PATH.test(path)))];
}

/** A path in the page tree: the page there, if there is one, and how many pages sit under it at any depth. */
export interface PageNode {
  path: string;
  title: string;
  page?: Page;
  below: number;
}

export function pageNode(pages: Page[], path: string): PageNode {
  const page = pages.find((p) => p.path === path);
  const below = pages.filter((p) => p.path.startsWith(`${path}/`)).length;
  return { path, title: page?.title ?? path.split("/").at(-1) ?? path, page, below };
}

/** The paths one level under `parent`, the top level when undefined; `skills` first at the top. */
export function pagesUnder(pages: Page[], parent?: string): PageNode[] {
  const depth = parent ? parent.split("/").length + 1 : 1;
  const under = parent ? pages.filter((page) => page.path.startsWith(`${parent}/`)) : pages;
  const paths = [...new Set(under.map((page) => page.path.split("/").slice(0, depth).join("/")))].toSorted();
  const ordered = parent ? paths : [...paths.filter((p) => p === SKILLS), ...paths.filter((p) => p !== SKILLS)];
  return ordered.map((path) => pageNode(pages, path));
}

/** What a page's text says about it: its title and its description. */
export function pageMeta(path: string, text: string): Pick<Page, "title" | "description"> {
  const front = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  const body = front ? text.slice(front[0].length) : text;
  const title = body.match(/^#[ \t]+(.+)$/m)?.[1]?.trim() || (path.split("/").at(-1) ?? path);
  const description = front ? frontDescription(front[1] ?? "") : undefined;
  return { title, ...(description && { description }) };
}

/** Frontmatter's `description`, as skills have it. */
function frontDescription(yaml: string): string | undefined {
  try {
    const data = Bun.YAML.parse(yaml) as { description?: unknown } | null;
    return typeof data?.description === "string" ? data.description.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** The pages an agent's `instructions` list, or none when they're written inline. */
export function instructionPages(agent: Pick<Agent, "instructions">): string[] {
  return typeof agent.instructions === "string" ? [] : agent.instructions;
}

/** `react`: `skills/react`. */
export const skillPath = (name: string) => `${SKILLS}/${name}`;
