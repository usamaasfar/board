import { Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { invalidSkill, isSkillPage, linksOf, type PageNode, pageNode, SKILLS } from "../../pages.ts";
import type { PageVersion, PageView } from "../../types.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, icons, markdownTheme, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { theme } from "../theme.ts";
import { listColumn, rowText } from "./list.ts";

/** Whether `path` is the skills page or a skill. */
export const isSkill = (path: string) => path === SKILLS || path.startsWith(`${SKILLS}/`);

/** The nodes above `path`, from the top: `design`, `design/product` for `design/product/roadmap`. */
function parentsOf(pages: PageView[], path: string): PageNode[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => pageNode(pages, segments.slice(0, i + 1).join("/")));
}

/**
 * The middle column for pages: the pages one level under the one you're inside, one per row, like threads and
 * sessions. A row with pages under it shows how many; `→` goes into it, `←` comes back up. Where you are shows in
 * the page's header on the right.
 */
export function pageList(nodes: PageNode[], selected: number, focused: boolean): Column {
  return listColumn(nodes, selected, focused, "No pages inside", (node, width) => {
    // The icon (`§` skills, `¶` the others, dim, as in the sidebar), the title, then how many pages are inside.
    // Design: no `›` after the count (`4 ›` was tried): next to the selection `›` it read as a second arrow. Having
    // a count at all is what says a page has pages inside. A path with no page of its own (only pages under it) is
    // dim, and so is a skill agents don't get (no description, or a name that doesn't match).
    const icon = theme.dim(isSkill(node.path) ? icons.skill : icons.page);
    const usable = node.page && !(isSkillPage(node.path) && invalidSkill(node.page));
    const title = usable ? rowText(node.title) : theme.dim(node.title);
    return spread(`${icon} ${title}`, node.below ? theme.dim(String(node.below)) : "", width);
  });
}

/**
 * A page: its title and where it sits, pinned; the text as markdown, scrolling; then the pages it links to, and who
 * edited and created it, on the bottom edge.
 */
export function pageDetail(
  node: PageNode | undefined,
  pages: PageView[],
  latest: PageVersion | undefined,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => {
    if (!node) return undefined;
    const { page } = node;
    const head = [header(node, pages, latest, width)];
    if (!page) return { head, body: () => ["", theme.dim(`No page here yet; ${node.below} under ${node.path}.`)] };
    return {
      head: [...head, ...skillLine(page, width)],
      body: (w) => ["", ...markdown(latest?.text, pages, w)],
      foot: ["", links(latest?.text ?? "", pages, width), ...(latest ? ["", meta(latest, width)] : [])],
    };
  });
}

/**
 * `Product · Design › Roadmap          5m` on one line: the title, then where it sits. The path gives way from its
 * start on narrow columns, then goes; the title stays.
 */
// Design: the breadcrumb lives only here, never as a row in the list; the list stays one row per page.
function header(node: PageNode, pages: PageView[], latest: PageVersion | undefined, width: number): string {
  const skill = isSkill(node.path);
  const edited = latest ? ago(latest.at) : "";
  const right = theme.dim([skill ? "skill" : "", edited].filter(Boolean).join(" · "));
  const title = theme.strong(node.title);
  const parents = parentsOf(pages, node.path).map((parent) => parent.title);
  const room = width - visibleWidth(node.title) - visibleWidth(right) - 5;
  let where = parents.join(" › ");
  for (let start = 1; visibleWidth(where) > room && start < parents.length; start++) {
    where = ["…", ...parents.slice(start)].join(" › ");
  }
  const left = parents.length && visibleWidth(where) <= room ? `${title} ${theme.dim(`· ${where}`)}` : title;
  return spread(left, right, width);
}

/**
 * Under a skill's header, what agents see of it in their prompt: its description; or why they don't get it.
 * Design: dim, one wrapped block, no label: it reads as the skill's subtitle.
 */
function skillLine(page: PageView, width: number): string[] {
  if (!isSkillPage(page.path)) return [];
  const why = invalidSkill(page);
  const line = why ? `Agents don't get this skill: it ${why}.` : (page.description ?? "");
  return ["", ...wrapTextWithAnsi(theme.dim(line), width)];
}

/** `Links  Roadmap · Decisions`: the pages its text links to, by title, cut to one line. */
function links(text: string, pages: PageView[], width: number): string {
  const titles = linksOf(text).map((path) => theme.muted(pageNode(pages, path).title));
  return truncateToWidth(`${theme.dim("Links  ")}${titles.join(theme.dim(" · ")) || theme.dim("none")}`, width, "…");
}

/** `version 12  ·  edited 5m by #2 engineer`. */
function meta({ version, at, by }: PageVersion, width: number): string {
  const line = `${theme.dim("version")} ${theme.muted(String(version))}${theme.dim("  ·  edited")} ${theme.muted(ago(at))} ${theme.dim("by")} ${author(by)}`;
  return truncateToWidth(line, width, "…");
}

/** Parsed once per text, not on every spinner frame. */
let parsed: { text: string; markdown: Markdown } | undefined;

/**
 * The page as markdown: no frontmatter, no title (the header has it). `[[links]]`, by title, and task ids are bold.
 * Design: bold, not underlined or colored, to stay neutral.
 */
function markdown(text: string | undefined, pages: PageView[], width: number): string[] {
  if (text === undefined) return [theme.dim("Loading…")];
  if (parsed?.text !== text) {
    const source = text
      .replace(/^---\n[\s\S]*?\n---\n?/, "")
      .replace(/^\s*#[ \t]+.*\n?/, "")
      .replace(/\[\[([^\]\s]+)\]\]/g, (_, path: string) => `**${pageNode(pages, path).title}**`)
      .replace(/(^|[^\w`*])(t-\d+)\b/gi, "$1**$2**");
    parsed = { text, markdown: new Markdown(source.trim(), 0, 0, markdownTheme, textStyles.message) };
  }
  const lines = parsed.markdown.render(width);
  return lines.some((line) => line.trim()) ? [...lines] : [theme.dim("Empty page.")];
}
