/** Pages' rules, shared by the server, the CLI and the TUI: paths, access, titles, links and skills. */
import type { Agent, Page } from "./contract/index.ts";

const SEGMENT = "[a-z0-9][a-z0-9-]*";

/** `design/product`: lowercase segments joined by `/`. */
export const PAGE_PATH = new RegExp(`^${SEGMENT}(/${SEGMENT})*$`);

/** A key of an agent's `pages`: a path, which covers the pages under it, or `*` for every page. */
export const PAGE_SCOPE = new RegExp(`^(\\*|${SEGMENT}(/${SEGMENT})*)$`);

/** The extensions only some agents get: page tools for agents with `pages`, the skill tool for agents with `skills`. */
export const PAGES_EXTENSION = "board-pages";
export const SKILLS_EXTENSION = "board-skills";

/** Skills are the pages under this one: `skills/react`. */
export const SKILLS = "skills";

export type Access = "read" | "write";

/**
 * What `agent` may do with the page at `path`: the most specific scope that covers it decides, so `design: write`
 * with `design/product: read` leaves `design/product` read-only. `write` includes reading.
 */
export function access(agent: Pick<Agent, "pages"> | undefined, path: string): Access | undefined {
  let best: { depth: number; access: Access } | undefined;
  for (const [scope, level] of Object.entries(agent?.pages ?? {})) {
    const covers = scope === "*" || path === scope || path.startsWith(`${scope}/`);
    const depth = scope === "*" ? 0 : scope.split("/").length;
    if (covers && (!best || depth > best.depth)) best = { depth, access: level };
  }
  return best?.access;
}

export const canRead = (agent: Pick<Agent, "pages"> | undefined, path: string) => access(agent, path) !== undefined;
export const canWrite = (agent: Pick<Agent, "pages"> | undefined, path: string) => access(agent, path) === "write";

/** What a page's text says about it: its title, its description and the pages it links to. */
export function pageMeta(path: string, text: string): Pick<Page, "title" | "description" | "links"> {
  const front = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  const body = front ? text.slice(front[0].length) : text;
  const title = body.match(/^#[ \t]+(.+)$/m)?.[1]?.trim() || (path.split("/").at(-1) ?? path);
  const links = [...body.matchAll(/\[\[([^\]\s]+)\]\]/g)].map((match) => match[1] ?? "");
  const description = front ? frontDescription(front[1] ?? "") : undefined;
  return { title, ...(description && { description }), links: [...new Set(links.filter((l) => PAGE_PATH.test(l)))] };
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

/** The extensions an agent's sessions get besides the ones every session has. */
export function pageExtensions(agent: Pick<Agent, "pages" | "skills">): string[] {
  return [
    ...(Object.keys(agent.pages).length ? [PAGES_EXTENSION] : []),
    ...(agent.skills.length ? [SKILLS_EXTENSION] : []),
  ];
}

/** The paths one level under `parent` (the top level when undefined), pages or not, in order. */
export function childrenOf(paths: string[], parent?: string): string[] {
  const depth = parent ? parent.split("/").length + 1 : 1;
  const under = parent ? paths.filter((path) => path.startsWith(`${parent}/`)) : paths;
  return [...new Set(under.map((path) => path.split("/").slice(0, depth).join("/")))].toSorted();
}

/** How many pages sit anywhere under `parent`. */
export function countUnder(paths: string[], parent: string): number {
  return paths.filter((path) => path.startsWith(`${parent}/`)).length;
}
