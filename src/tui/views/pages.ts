import { Markdown, truncateToWidth } from "@earendil-works/pi-tui";
import type { Page } from "../../contract/index.ts";
import { childrenOf, countUnder, SKILLS } from "../../pages.ts";
import { theme } from "../../theme.ts";
import { type Column, scrollArea } from "../frame.ts";
import { author, markdownTheme, textStyles } from "../style.ts";
import { ago, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";
import type { TaskScroll } from "./tasks.ts";

/** A row of the page list: a path, the page there if there is one, and how many pages sit under it. */
export interface PageRow {
  path: string;
  page?: Page;
  below: number;
}

/** The rows for the pages one level under `inside`: the page `inside` itself first, then the paths under it. */
export function pageRows(pages: Page[], inside: string): PageRow[] {
  const paths = pages.map((page) => page.path);
  const byPath = new Map(pages.map((page) => [page.path, page]));
  const row = (path: string) => ({ path, page: byPath.get(path), below: countUnder(paths, path) });
  return [...(byPath.has(inside) ? [{ ...row(inside), below: 0 }] : []), ...childrenOf(paths, inside).map(row)];
}

/** The top-level paths, skills first. */
export function topLevel(pages: Page[]): string[] {
  const top = childrenOf(pages.map((page) => page.path));
  return [...top.filter((path) => path === SKILLS), ...top.filter((path) => path !== SKILLS)];
}

/** One level of pages: the title, then how many pages sit under it, dim, like the counts in the sidebar. */
export function pageList(rows: PageRow[], inside: string, selected: number, focused: boolean): Column {
  return listColumn(rows, selected, focused, "No pages", (row, width, isSelected) => {
    const name = row.path === inside ? row.path.split("/").at(-1) : row.path.slice(inside.length + 1);
    const title = row.page ? rowText(row.page.title, isSelected) : theme.dim(name ?? row.path);
    return spread(title, row.below ? theme.dim(`${row.below} ›`) : "", width);
  });
}

/**
 * A page: its title and path pinned, the markdown scrolling under them, then its links, the pages that link to it,
 * and who edited and created it, on the bottom edge.
 */
export function pageDetail(
  row: PageRow | undefined,
  pages: Page[],
  text: string | undefined,
  scroll: TaskScroll,
  focused: boolean,
): Column {
  return {
    width: 0,
    render: () => [],
    fill: (width, rows) => {
      if (!row) return [];
      const { page } = row;
      if (!page) return [theme.strong(row.path), "", theme.dim(`${row.below} pages under ${row.path}.`)];
      const head = [
        spread(theme.strong(page.title), theme.dim(ago(page.editedAt)), width),
        theme.dim(truncateToWidth(page.path, width, "…")),
      ];
      const foot = ["", ...footer(page, pages, width)];
      const body = scrollArea(
        (w) => ["", ...markdown(text, w)],
        width,
        rows - head.length - foot.length,
        scroll.offset,
        focused,
      );
      scroll.max = body.max;
      const gap = Array<string>(Math.max(0, rows - head.length - body.lines.length - foot.length)).fill("");
      return [...head, ...body.lines, ...gap, ...foot];
    },
  };
}

/** `Links`, `Linked by`, then `edited by tester-2 5m · created by captain 2d`. */
function footer(page: Page, pages: Page[], width: number): string[] {
  const linkedBy = pages.filter((other) => other.links.includes(page.path)).map((other) => other.path);
  const list = (label: string, paths: string[]) =>
    paths.length ? [truncateToWidth(`${theme.dim(label.padEnd(10))}${theme.muted(paths.join(", "))}`, width, "…")] : [];
  const by = (verb: string, who: string, at: number) => `${theme.dim(verb)} ${author(who)} ${theme.dim(ago(at))}`;
  return [
    ...list("Links", page.links),
    ...list("Linked by", linkedBy),
    truncateToWidth(
      `${by("edited by", page.editedBy, page.editedAt)}${theme.dim("  ·  ")}${by("created by", page.createdBy, page.createdAt)}`,
      width,
      "…",
    ),
  ];
}

/** Parsed once per text, not on every spinner frame. */
let parsed: { text: string; markdown: Markdown } | undefined;

/** The page as markdown: no frontmatter, no title (the header has it), and `[[links]]` in bold. */
function markdown(text: string | undefined, width: number): string[] {
  if (text === undefined) return [theme.dim("Loading…")];
  if (parsed?.text !== text) {
    const source = text
      .replace(/^---\n[\s\S]*?\n---\n?/, "")
      .replace(/^\s*#[ \t]+.*\n?/, "")
      .replace(/\[\[([^\]\s]+)\]\]/g, "**$1**");
    parsed = { text, markdown: new Markdown(source.trim(), 0, 0, markdownTheme, textStyles.answer) };
  }
  const lines = parsed.markdown.render(width);
  return lines.some((line) => line.trim()) ? [...lines] : [theme.dim("Empty page.")];
}
