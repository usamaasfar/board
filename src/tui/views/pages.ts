import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Page } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import { isSkill, type PageNode, pageNode, parentsOf } from "../data.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, icons, markdownTheme, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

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
    // dim.
    const icon = theme.dim(isSkill(node.path) ? icons.skill : icons.page);
    const title = node.page ? rowText(node.title) : theme.dim(node.title);
    return spread(`${icon} ${title}`, node.below ? theme.dim(String(node.below)) : "", width);
  });
}

/**
 * A page: its title and where it sits, pinned; the text as markdown, scrolling; then its links, the pages that link
 * to it, and who edited and created it, on the bottom edge.
 */
export function pageDetail(
  node: PageNode | undefined,
  pages: Page[],
  text: string | undefined,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => {
    if (!node) return undefined;
    const { page } = node;
    const head = [header(node, pages, width)];
    if (!page) return { head, body: () => ["", theme.dim(`No page here yet; ${node.below} under ${node.path}.`)] };
    return {
      head,
      body: (w) => ["", ...markdown(text, pages, w)],
      foot: ["", ...links(page, pages, width), "", ...meta(page, width)],
    };
  });
}

/**
 * `Product · Design › Roadmap          5m` on one line: the title, then where it sits. The path gives way from its
 * start on narrow columns, then goes; the title stays.
 */
// Design: the breadcrumb lives only here, never as a row in the list; the list stays one row per page.
function header(node: PageNode, pages: Page[], width: number): string {
  const skill = isSkill(node.path);
  const edited = node.page ? ago(node.page.editedAt) : "";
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

/** `Links      Roadmap · Decisions` and `Linked by  Product`, by title, each cut to one line. */
function links(page: Page, pages: Page[], width: number): string[] {
  const titles = (paths: string[]) => paths.map((path) => pageNode(pages, path).title);
  const linkedBy = pages.filter((other) => other.links.includes(page.path)).map((other) => other.path);
  const row = (label: string, names: string[]) =>
    truncateToWidth(
      `${theme.dim(label.padEnd(11))}${names.length ? names.map(theme.muted).join(theme.dim(" · ")) : theme.dim("none")}`,
      width,
      "…",
    );
  return [row("Links", titles(page.links)), row("Linked by", titles(linkedBy))];
}

/** `edited 5m by tester-2  ·  created 3d by manager`, split in two when it doesn't fit. */
function meta(page: Page, width: number): string[] {
  const by = (verb: string, at: number, who: string) =>
    `${theme.dim(verb)} ${theme.muted(ago(at))} ${theme.dim("by")} ${author(who)}`;
  const edited = by("edited", page.editedAt, page.editedBy);
  const created = by("created", page.createdAt, page.createdBy);
  const line = `${edited}${theme.dim("  ·  ")}${created}`;
  if (visibleWidth(line) <= width) return [line];
  return [truncateToWidth(edited, width, "…"), truncateToWidth(created, width, "…")];
}

/** Parsed once per text, not on every spinner frame. */
let parsed: { text: string; markdown: Markdown } | undefined;

/**
 * The page as markdown: no frontmatter, no title (the header has it). `[[links]]`, by title, and task ids are bold.
 * Design: bold, not underlined or colored, to stay neutral.
 */
function markdown(text: string | undefined, pages: Page[], width: number): string[] {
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
