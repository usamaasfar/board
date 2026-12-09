import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Channel, Message, Thread } from "../../contract/index.ts";
import { address } from "../../format.ts";
import { emphasis, theme } from "../../theme.ts";
import type { Column } from "../frame.ts";
import { ago, spread } from "../text.ts";
import { listColumn } from "./list.ts";

/** A channel's threads, newest activity first. */
export function threadList(threads: Thread[], selected: number, focused: boolean): Column {
  return listColumn(threads, selected, focused, (thread, isSelected, width) => [
    spread(emphasis(thread.preview, isSelected), theme.dim(ago(thread.updatedAt)), width),
    theme.dim(`${address(thread)} · ${thread.messages} messages`),
  ]);
}

/** The selected thread's messages, live, or the channel's description while it has no thread. */
export function threadDetail(channel: Channel, messages: Message[] | undefined, unavailable = false): Column {
  return {
    width: 40,
    scrollTo: "end",
    render: (width) => {
      const lines = messages
        ? messages.flatMap((message) => [
            "",
            spread(theme.strong(message.author), theme.dim(ago(message.at)), width),
            ...wrapTextWithAnsi(message.text, width).map(theme.text),
          ])
        : [theme.strong(`#${channel.name}`), "", ...wrapTextWithAnsi(channel.description, width).map(theme.text)];
      if (unavailable) lines.push(theme.dim("Thread disconnected. Reselect it to retry."));
      return lines;
    },
  };
}
