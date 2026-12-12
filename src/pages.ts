/** Pages' rules: paths, write access, titles, levels and skills. */
import type { Page } from "./types.ts";

const SEGMENT = "[a-z0-9][a-z0-9-]*";

/** `design/product`: lowercase segments joined by `/`. */
export const PAGE_PATH = new RegExp(`^${SEGMENT}(/${SEGMENT})*$`);

/** An entry of the manager's `pages`: a path, which covers the pages under it, or `*` for every page. */
export const PAGE_SCOPE = new RegExp(`^(\\*|${SEGMENT}(/${SEGMENT})*)$`);

/** Skills are the pages under this one: `skills/react`. */
const SKILLS = "skills";

/** Whether `scopes` (the manager's `pages`) cover `path`. */
export function canWrite(scopes: string[], path: string): boolean {
  return scopes.some((scope) => scope === "*" || path === scope || path.startsWith(`${scope}/`));
}

/** A path in the page tree: the page there, if there is one, and how many pages sit under it at any depth. */
interface PageNode {
  path: string;
  title: string;
  page?: Page;
  below: number;
}

/** The paths one level under `parent`, the top level when undefined; `skills` first at the top. */
export function pagesUnder(pages: Page[], parent?: string): PageNode[] {
  const depth = parent ? parent.split("/").length + 1 : 1;
  const under = parent ? pages.filter((page) => page.path.startsWith(`${parent}/`)) : pages;
  const paths = [...new Set(under.map((page) => page.path.split("/").slice(0, depth).join("/")))].toSorted();
  const ordered = parent ? paths : [...paths.filter((p) => p === SKILLS), ...paths.filter((p) => p !== SKILLS)];
  return ordered.map((path) => {
    const page = pages.find((p) => p.path === path);
    const below = pages.filter((p) => p.path.startsWith(`${path}/`)).length;
    return { path, title: page?.title ?? path.split("/").at(-1) ?? path, page, below };
  });
}

/** What a page's text says about it: its title, and the `name` and `description` in its frontmatter, as skills have. */
export function pageMeta(path: string, text: string): Pick<Page, "title" | "name" | "description"> {
  const front = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  const body = front ? text.slice(front[0].length) : text;
  const title = body.match(/^#[ \t]+(.+)$/m)?.[1]?.trim() || (path.split("/").at(-1) ?? path);
  const name = front && field(front[1] ?? "", "name");
  const description = front && field(front[1] ?? "", "description");
  return { title, ...(name && { name }), ...(description && { description }) };
}

/** A string field of frontmatter, trimmed; undefined when it isn't one. */
function field(yaml: string, key: string): string | undefined {
  try {
    const value = (Bun.YAML.parse(yaml) as Record<string, unknown> | null)?.[key];
    return typeof value === "string" ? value.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** `react`: `skills/react`. */
export const skillPath = (name: string) => `${SKILLS}/${name}`;

/**
 * Why the page for the skill `name` isn't one, as the Agent Skills format has it (agentskills.io): it must exist, and
 * its frontmatter must have a `description`, the text that says when to load it. A `name` there must match.
 */
export function skillProblem(name: string, pages: Page[]): string | undefined {
  const page = pages.find((p) => p.path === skillPath(name));
  if (!page) return `${skillPath(name)} doesn't exist`;
  if (!page.description) return `${page.path} has no description in its frontmatter`;
  if (page.name && page.name !== name) return `${page.path} is named "${page.name}" in its frontmatter`;
  return undefined;
}
