import { theme } from "../../theme.ts";
import type { Column } from "../frame.ts";
import { invert } from "../style.ts";

/** Every middle column is this wide, so switching sections never moves the divider. */
const LIST_WIDTH = 40;

/** One item as a single line, without its selection marker. `selected` brightens its main text. */
export type Row<T> = (item: T, width: number, selected: boolean) => string;

/** A row's main text: gray, and white on the selected row, so the list reads like its secondary text. */
export const rowText = (text: string, selected: boolean) => (selected ? theme.text(text) : theme.muted(text));

/** The middle column: one line per item, `›` on the selected one, inverted while the column has focus. */
export function listColumn<T>(items: T[], selected: number, focused: boolean, empty: string, row: Row<T>): Column {
  return {
    width: LIST_WIDTH,
    scrollTo: selected,
    render: (width) => {
      if (!items.length) return [theme.dim(`  ${empty}`)];
      return items.map((item, i) => {
        const line = `${i === selected ? "›" : " "} ${row(item, width - 2, i === selected)}`;
        return i === selected && focused ? invert(line, width) : line;
      });
    },
  };
}
