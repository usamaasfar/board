import type { Column } from "../frame.ts";
import { highlight } from "../text.ts";

/** Renders one list item as exactly two lines. */
export type ListItem<T> = (item: T, selected: boolean, width: number) => [string, string];

/** The middle column: items of two lines each, separated by a blank line. */
export function listColumn<T>(items: T[], selected: number, focused: boolean, render: ListItem<T>): Column {
  return {
    width: 34,
    scrollTo: selected * 3 + 1,
    render: (width) =>
      items.flatMap((item, i) => {
        const lines = render(item, i === selected, width);
        return [...(i === selected && focused ? lines.map((line) => highlight(line, width)) : lines), ""];
      }),
  };
}
