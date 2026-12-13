import { Markdown, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ConversationView } from "../../contract.ts";
import { theme } from "../../theme.ts";
import { roomMessage } from "../../transcript.ts";
import type { Message, Room, Sandbox } from "../../types.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, MUTED_OPEN, messageTheme, spinner, textStyles } from "../style.ts";
import { ago, clock, dayLabel, sameDay, spread } from "../text.ts";
import { listColumn } from "./list.ts";

/** Messages from one author this close together share a header. */
const GROUP_MS = 5 * 60_000;

/**
 * Every room: `#n title`, then how many run in it and when it was last used. Closed rooms are dim.
 * Design: numbers pad to the widest (`#1 ` vs `#12`), so titles line up; the number is dim.
 */
export function roomList(rooms: Room[], running: (room: Room) => number, selected: number, focused: boolean): Column {
  const digits = Math.max(0, ...rooms.map((room) => String(room.id).length)) + 1;
  return listColumn(rooms, selected, focused, "No rooms", (room, width) => {
    const number = theme.dim(`#${room.id}`.padEnd(digits + 1));
    const title = room.closedAt ? theme.dim(room.title) : theme.text(room.title);
    const n = running(room);
    const right = theme.dim(`${room.closedAt ? "closed" : n ? String(n) : ""}  ${ago(room.activeAt).padStart(3)}`);
    return spread(`${number}${title}`, right, width);
  });
}

/**
 * A room as a conversation, live, under its header: what the coding agent and the sessions sent its manager, and the
 * manager's answers; then a line for each one at work.
 */
export function roomDetail(
  room: Room,
  sandbox: Sandbox | undefined,
  cost: number,
  view: ConversationView | undefined,
  working: string[],
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
): Column {
  return detailColumn(scroll, focused, (width) => {
    const messages = view?.entries.flatMap((entry) => messageOf(entry) ?? []);
    return {
      head: [spread(theme.strong(`#${room.id} ${room.title}`), roomStatus(sandbox, cost), width), ""],
      body: (w) => [
        ...(messages ? conversation(messages, w) : [theme.dim("Loading…")]),
        ...(working.length ? [""] : []),
        ...working.map((who) => `  ${spinner()} ${author(who)} ${theme.dim("is working")}`),
        ...(unavailable ? ["", theme.dim("Room disconnected. Reselect it to retry.")] : []),
      ],
    };
  });
}

/** The room's sandbox, its work against the branch it opened from, and what the room has cost. */
function roomStatus(sandbox: Sandbox | undefined, cost: number): string {
  const parts: string[] = [];
  if (sandbox) {
    const mark = { active: theme.green("●"), idle: theme.dim("○"), removed: theme.dim("◌") }[sandbox.status];
    parts.push(`${mark} ${theme.muted(sandbox.status)}`);
    const diff = sandbox.diff;
    if (diff?.files)
      parts.push(
        `${theme.green(`+${diff.added}`)} ${theme.red(`−${diff.removed}`)} ${theme.dim(`· ${diff.files} ${diff.files === 1 ? "file" : "files"}`)}`,
      );
    else if (diff) parts.push(theme.dim("no changes"));
  }
  parts.push(theme.muted(`$${cost.toFixed(2)}`));
  return parts.join("   ");
}

/**
 * Messages like Slack: every author as `◆ name  time`, a few minutes of one author under one header, and a divider
 * between days. The coding agent's own messages (`user`) have no header.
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
    if (message.from === "user") {
      if (prev || newDay) lines.push("");
      lines.push(...userText(message, width));
      return;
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

/**
 * Design: the user's messages (the coding agent's, and the task notes that reach the manager as theirs) have no `◆ user`
 * header: they sit behind a `┃` bar, their time dim at the right of the first line.
 */
function userText(message: Message, width: number): string[] {
  const bar = theme.dim("┃ ");
  const time = theme.dim(clock(message.at));
  // Every line keeps the bar, blank ones too, so one message reads as one.
  return message.text
    .trim()
    .split("\n")
    .flatMap((line) => (line.trim() ? wrapTextWithAnsi(line, width - 2 - visibleWidth(time) - 2) : [""]))
    .map((line, i) => (i ? bar + theme.text(line) : spread(bar + theme.text(line), time, width)));
}
