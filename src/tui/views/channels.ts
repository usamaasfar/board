import { Markdown, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Channel, Message, Thread } from "../../contract/index.ts";
import { address } from "../../format.ts";
import { theme } from "../../theme.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, MUTED_OPEN, messageTheme, spinner, textStyles } from "../style.ts";
import { ago, clock, dayLabel, sameDay, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/** Messages from one author this close together share a header. */
const GROUP_MS = 5 * 60_000;

/**
 * A channel's threads: the number, the first message, then the count and age. Design: no spinner; the manager
 * doesn't read threads live. The `#n` number is the row's icon, like `#` for channels.
 */
export function threadList(threads: Thread[], selected: number, focused: boolean): Column {
  // Design: numbers pad to the widest (`#1 ` vs `#12`), so titles line up; the number is dim, the title white.
  const digits = Math.max(0, ...threads.map((thread) => String(thread.id).length)) + 1;
  return listColumn(threads, selected, focused, "No threads", (thread, width) => {
    const number = theme.dim(`#${thread.id}`.padEnd(digits + 1));
    const right = theme.dim(`${thread.messages}  ${ago(thread.updatedAt).padStart(3)}`);
    return spread(`${number}${rowText(thread.preview)}`, right, width);
  });
}

/**
 * A thread's messages, live, under its address, with a line for each subscriber at work; the channel's description
 * while it has no thread.
 */
export function threadDetail(
  channel: Channel,
  thread: Thread | undefined,
  messages: Message[] | undefined,
  busy: Set<string>,
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => {
    if (!thread) return { head: [], body: (w) => about(channel, w) };
    const sessions = working(thread, busy);
    return {
      head: [spread(theme.strong(`# ${channel.name}`), theme.dim(address(thread)), width), ""],
      body: (w) => [
        ...(messages ? conversation(messages, w) : [theme.dim("Loading…")]),
        ...(sessions.length ? [""] : []),
        ...sessions.map((session) => `  ${spinner()} ${author(session)} ${theme.dim("is working")}`),
        ...(unavailable ? ["", theme.dim("Thread disconnected. Reselect it to retry.")] : []),
      ],
    };
  });
}

/** The thread's subscribers working on a run now. */
function working(thread: Thread, busy: Set<string>): string[] {
  return thread.subscribers.filter((session) => busy.has(session));
}

function about(channel: Channel, width: number): string[] {
  const description = channel.description ? wrapTextWithAnsi(channel.description, width).map(theme.muted) : [];
  return [
    theme.strong(`# ${channel.name}`),
    "",
    ...description,
    ...(description.length ? [""] : []),
    theme.dim("No threads yet."),
  ];
}

/**
 * Messages like Slack, for threads and task comments: every author as `◆ name  time`, a few minutes of one author
 * under one header, and a divider between days.
 */
export function conversation(messages: Message[], width: number): string[] {
  const lines: string[] = [];
  const first = messages[0];
  const spansDays = messages.some((message) => first && !sameDay(message.at, first.at));
  messages.forEach((message, i) => {
    const prev = messages[i - 1];
    const newDay = spansDays && (!prev || !sameDay(prev.at, message.at));
    if (newDay) {
      if (prev) lines.push("");
      lines.push(dayDivider(message.at, width));
    }
    const grouped = !newDay && prev?.author === message.author && message.at - prev.at < GROUP_MS;
    if (!grouped) {
      if (prev || newDay) lines.push("");
      lines.push(`${author(message.author, `◆ ${message.author}`, true)}  ${theme.dim(clock(message.at))}`);
    }
    lines.push(...messageText(message, width));
  });
  return lines;
}

function dayDivider(time: number, width: number): string {
  const label = ` ${dayLabel(time)} `;
  const side = theme.line("─".repeat(Math.max(2, Math.floor((width - label.length) / 2))));
  return side + theme.dim(label) + side;
}

/** Messages never change, so each parses once; the spinner redraws several times a second. */
const parsed = new WeakMap<Message, Markdown>();

/** Muted markdown, indented under its header. Task ids are bold; mentions take their author's color. */
function messageText(message: Message, width: number): string[] {
  let text = parsed.get(message);
  if (!text) {
    text = new Markdown(
      message.text.replace(/(^|[^\w`])(t-\d+)\b/gi, "$1**$2**"),
      2,
      0,
      messageTheme,
      textStyles.message,
    );
    parsed.set(message, text);
  }
  // Mentions are colored after wrapping, so a color never splits across lines; gray resumes after each.
  // Design: no "is writing…" indicator anywhere: messages arrive whole through `thread_send`.
  return text.render(width).map((line) => line.replace(/@[\w-]+/g, (at) => author(at.slice(1), at, true) + MUTED_OPEN));
}
