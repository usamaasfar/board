import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Message, Thread } from "../../contract/index.ts";
import type { Column } from "../frame.ts";
import { ago, clock, spread } from "../text.ts";
import { emphasis, theme } from "../theme.ts";
import { listColumn } from "./list.ts";

export interface ThreadSummary {
  thread: Thread;
  messages: Message[];
}

export function threadList(threads: ThreadSummary[], selected: number, focused: boolean): Column {
  return listColumn(threads, selected, focused, ({ thread, messages }, isSelected, width) => {
    const last = messages.at(-1);
    const count = `${messages.length} ${messages.length === 1 ? "msg" : "msgs"}`;
    const authors = [...new Set(messages.map((message) => message.author))].join(", ");
    return [
      spread(emphasis(thread.title, isSelected), last ? theme.dim(ago(last.at)) : "", width),
      theme.dim(`${count} · ${authors}`),
    ];
  });
}

export function threadDetail(messages: Message[]): Column {
  return {
    width: 40,
    scrollTo: "end",
    render: (width) =>
      messages.flatMap((message, i) => [
        ...(i > 0 ? [""] : []),
        spread(theme.strong(message.author), theme.dim(clock(message.at)), width),
        ...wrapTextWithAnsi(message.body, width).map(theme.text),
      ]),
  };
}
