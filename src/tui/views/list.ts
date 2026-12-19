import type { Column } from "../frame.ts";
import { invert } from "../style.ts";
import { theme } from "../theme.ts";

/** One item as a single line, without its selection marker. */
export type Row<T> = (item: T, width: number) => string;

/** What an empty list shows: one dim line, or lines laid out for its width. */
export type EmptyCell = string | ((width: number) => string[]);

/**
 * A row's main text: white, like the sidebar, so every column reads at the same weight.
 * Design: tried gray with white only when selected; gray titles next to the white sidebar read as a smaller font.
 */
export const rowText = (text: string) => theme.text(text);

/**
 * The middle column: one line per item, `›` on the selected one, inverted while the column has focus, under a `head`
 * line or above pinned `foot` lines when given. Its width comes from the layout (`App.render`), the same in every
 * section.
 * Design: one shared width, not one per section; per-section widths (34/36/40) made the divider jump.
 */
export function listColumn<T>(
  items: T[],
  selected: number,
  focused: boolean,
  empty: EmptyCell,
  row: Row<T>,
  {
    head,
    foot,
  }: { head?: (width: number) => string; foot?: { render(width: number): string[]; flush?: boolean } } = {},
): Column {
  return {
    width: 0,
    scrollTo: selected + (head ? 1 : 0),
    foot,
    render: (width) => {
      const top = head ? [head(width)] : [];
      if (!items.length) return [...top, ...(typeof empty === "function" ? empty(width) : [theme.dim(`  ${empty}`)])];
      return [
        ...top,
        ...items.map((item, i) => {
          // Design: `›` then one space, then the row; the row's first character lines up with the sidebar's names.
          // Rows add no indent of their own: a mark slot (spinner, glyph) is only there when every row has one.
          const line = `${i === selected ? "›" : " "} ${row(item, width - 2)}`;
          return i === selected && focused ? invert(line, width) : line;
        }),
      ];
    },
  };
}
