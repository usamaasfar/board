import { Markdown } from "@earendil-works/pi-tui";
import type { ConversationView } from "../../contract.ts";
import { theme } from "../../theme.ts";
import { roomMessage } from "../../transcript.ts";
import type { Message, Room } from "../../types.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, MUTED_OPEN, messageTheme, spinner, textStyles } from "../style.ts";
import { ago, clock, dayLabel, sameDay, spread } from "../text.ts";
import { listColumn, rowText } from "./list.ts";

/** Messages from one author this close together share a header. */
const GROUP_MS = 5 * 60_000;

/**
 * Rooms: the number, the title, then the sessions in it and its age. Design: no spinner; the sidebar shows which rooms
 * are at work. The `#n` number is the row's icon.
 */
export function roomList(rooms: Room[], sessions: (room: Room) => number, selected: number, focused: boolean): Column {
  // Design: numbers pad to the widest (`#1 ` vs `#12`), so titles line up; the number is dim, the title white.
  const digits = Math.max(0, ...rooms.map((room) => String(room.id).length)) + 1;
  return listColumn(rooms, selected, focused, "No rooms", (room, width) => {
    const number = theme.dim(`#${room.id}`.padEnd(digits + 1));
    const right = theme.dim(`${sessions(room)}  ${ago(room.activeAt).padStart(3)}`);
    return spread(`${number}${rowText(room.title)}`, right, width);
  });
}

/**
 * A room as a conversation, live, under its number: what the coding agent and the sessions sent its manager, and the
 * manager's answers; then a line for each one at work.
 */
export function roomDetail(
  room: Room | undefined,
  view: ConversationView | undefined,
  working: string[],
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => {
    if (!room) return { head: [], body: () => [theme.dim("No rooms yet. A coding agent opens them.")] };
    const messages = view?.entries.flatMap((entry) => messageOf(entry) ?? []);
    return {
      head: [spread(theme.strong(`#${room.id} ${room.title}`), theme.dim(`board/room-${room.id}`), width), ""],
      body: (w) => [
        ...(messages ? conversation(messages, w) : [theme.dim("Loading…")]),
        ...(working.length ? [""] : []),
        ...working.map((who) => `  ${spinner()} ${author(who)} ${theme.dim("is working")}`),
        ...(unavailable ? ["", theme.dim("Room disconnected. Reselect it to retry.")] : []),
      ],
    };
  });
}

/**
 * Messages like Slack: every author as `◆ name  time`, a few minutes of one author under one header, and a divider
 * between days.
 */
function conversation(messages: Message[], width: number): string[] {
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
    const grouped = !newDay && prev?.from === message.from && message.at - prev.at < GROUP_MS;
    if (!grouped) {
      if (prev || newDay) lines.push("");
      lines.push(`${author(message.from, `◆ ${message.from}`, true)}  ${theme.dim(clock(message.at))}`);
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

/** Entries never change, so each becomes a message once, and keeps its parsed text below. */
const messages = new WeakMap<object, Message | undefined>();

function messageOf(entry: Parameters<typeof roomMessage>[0]): Message | undefined {
  if (!messages.has(entry)) messages.set(entry, roomMessage(entry));
  return messages.get(entry);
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
  return text.render(width).map((line) => line.replace(/@[\w-]+/g, (at) => author(at.slice(1), at, true) + MUTED_OPEN));
}
