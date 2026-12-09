import { theme } from "../../theme.ts";
import type { Column } from "../frame.ts";
import { invert } from "../style.ts";

/**
 * Every middle column is this wide, so switching sections never moves the divider.
 * Design: one shared width, not one per section; per-section widths (34/36/40) made the divider jump.
 */
const LIST_WIDTH = 50;

/** One item as a single line, without its selection marker. */
export type Row<T> = (item: T, width: number) => string;

/**
 * A row's main text: white, like the sidebar, so every column reads at the same weight.
 * Design: tried gray with white only when selected; gray titles next to the white sidebar read as a smaller font.
 */
export const rowText = (text: string) => theme.text(text);

/** The middle column: one line per item, `›` on the selected one, inverted while the column has focus. */
export function listColumn<T>(items: T[], selected: number, focused: boolean, empty: string, row: Row<T>): Column {
  return {
    width: LIST_WIDTH,
    scrollTo: selected,
    render: (width) => {
      if (!items.length) return [theme.dim(`  ${empty}`)];
      return items.map((item, i) => {
        // Design: `›` then one space, then the row; the row's first character lines up with the sidebar's names.
        // Rows add no indent of their own: a mark slot (spinner, glyph) is only there when every row has one.
        const line = `${i === selected ? "›" : " "} ${row(item, width - 2)}`;
        return i === selected && focused ? invert(line, width) : line;
      });
    },
  };
}
