/** Folder entry Markdown becomes the page for its directory. */
export const FOLDER_PAGE = /^(?:index|readme|skill)$/i;

/** Change links in prose, not in frontmatter, fenced code or inline code. */
export function rewriteMarkdown(text: string, rewrite: (prose: string) => string): string {
  const code =
    /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*\r?$|(?![\s\S]))|(?<![`\\])(`+)(?!`)[^\n]*?(?<!`)\2(?!`)/gm;
  let result = text.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0] ?? "";
  let from = result.length;
  code.lastIndex = from;
  for (const match of text.matchAll(code)) {
    result += rewrite(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return result + rewrite(text.slice(from));
}
