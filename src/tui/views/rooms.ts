import type { ConversationView } from "@earendil-works/pi-durable";
import { Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { RoomView, SessionView } from "../../shared/overview.ts";
import type { Diff } from "../../shared/sandbox.ts";
import { type Message, messageOf as parse, toolCalls } from "../../shared/transcript.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import { author, invert, MUTED_OPEN, messageTheme, spinner, textStyles } from "../style.ts";
import { ago, clock, dayLabel, sameDay, spread } from "../text.ts";
import { theme } from "../theme.ts";
import { listColumn } from "./list.ts";

/** Messages from one author this close together share a header. */
const GROUP_MS = 5 * 60_000;

/** `#2 engineer`, or `manager`. */
const sessionName = (session: SessionView) =>
  session.key === "manager" ? "manager" : `#${session.key} ${session.worker}`;

/** Dollars, or a dash when unknown: nothing ran yet, or its model has no prices. */
const dollars = (cost: number | undefined) => (cost === undefined ? "$–" : `$${cost.toFixed(2)}`);

/**
 * Every room: `#n title`, then how many run in it and when it was last used. Closed rooms are dim.
 * Design: numbers pad to the widest (`#1 ` vs `#12`), so titles line up; the number is dim.
 */
export function roomList(rooms: RoomView[], selected: number, focused: boolean): Column {
  const digits = Math.max(0, ...rooms.map((room) => String(room.id).length)) + 1;
  return listColumn(rooms, selected, focused, "No rooms", (room, width) => {
    const number = theme.dim(`#${room.id}`.padEnd(digits + 1));
    const title = room.closedAt ? theme.dim(room.title) : theme.text(room.title);
    const n = room.sessions.filter((session) => session.working).length;
    const right = theme.dim(`${room.closedAt ? "closed" : n ? String(n) : ""}  ${ago(room.activeAt).padStart(3)}`);
    return spread(`${number}${title}`, right, width);
  });
}

export interface RoomDetail {
  room: RoomView;
  view?: ConversationView;
  /** The selected session, while the Workers list has focus. */
  selected?: number;
  unavailable: boolean;
  scroll: Scroll;
  focused: boolean;
}

/**
 * A room as a conversation, live, under its header: what the coding agent and the sessions sent its manager, and the
 * manager's answers. Its Workers list sits at the bottom.
 */
export function roomDetail({ room, view, selected, unavailable, scroll, focused }: RoomDetail): Column {
  const working = room.sessions[0]?.working;
  return detailColumn(scroll, focused, (width) => {
    const messages = view?.entries.flatMap((entry) => messageOf(entry) ?? []);
    return {
      head: [spread(theme.strong(`#${room.id} ${room.title}`), roomStatus(room), width), ""],
      body: (w) => [
        ...(messages ? conversation(messages, w, "coding agent") : [theme.dim("Loading…")]),
        ...(working ? ["", `  ${spinner()} ${author("manager")} ${theme.dim("is working")}`] : []),
        ...(room.waiting && !working ? ["", `  ${theme.text("?")} ${theme.dim("waiting for your decision")}`] : []),
        ...(unavailable ? ["", theme.dim("Room disconnected. Reselect it to retry.")] : []),
      ],
      foot: workerList(room.sessions.slice(1), selected, width),
    };
  });
}

/**
 * Each session as a row: its name, its brief, how long it has worked and what it cost; under one at work, what it's
 * doing now. Finished ones fold into one line, unless the list has focus.
 */
function workerList(sessions: SessionView[], selected: number | undefined, width: number): string[] {
  if (!sessions.length) return [];
  const shown = selected === undefined ? sessions.filter((session) => session.working) : sessions;
  const done = sessions.length - shown.length;
  const rows = shown.flatMap((session, i) => {
    const { working, brief, doing, cost } = session;
    const last = i === shown.length - 1 && !done;
    const facts = [working && brief && duration(Date.now() - brief.at), dollars(cost)];
    const mark = working ? spinner() : theme.green("✓");
    const name = sessionName(session);
    const line = spread(
      `${mark} ${author(name, name, true)}  ${theme.dim(brief?.text ?? "")}`,
      theme.dim(facts.filter(Boolean).join(" · ")),
      width - 3,
    );
    const row = theme.line(last ? "╰─ " : "├─ ") + (i === selected ? invert(line, width - 3) : line);
    const now = truncateToWidth(theme.dim(`⎿ ${doing ?? "thinking…"}`), width - 5, "…");
    const under = working ? [`${theme.line(last ? "   " : "│  ")}  ${now}`] : [];
    return [row, ...under];
  });
  return [
    "",
    theme.muted("Workers"),
    ...rows,
    ...(done ? [`${theme.line("╰─ ")}${theme.green("✓")} ${theme.dim(`${done} done`)}`] : []),
  ];
}

/**
 * A session as a conversation, live: the manager's messages to it behind the bar, a dim line per tool call, and its
 * answers under its name. Its model, thinking, context use and cost head it.
 */
export function sessionDetail(
  room: RoomView,
  session: SessionView,
  view: ConversationView | undefined,
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
): Column {
  const name = sessionName(session);
  return detailColumn(scroll, focused, (width) => {
    const items = view?.entries.flatMap((entry): (Message | Call)[] => {
      const message = messageOf(entry, name);
      return [...toolCalls(entry).map(({ line }) => ({ call: line })), ...(message ? [message] : [])];
    });
    const state = session.working ? `${spinner()} ${theme.muted("working")}` : theme.dim("idle");
    const context = session.context === undefined ? "–" : `${Math.round(session.context * 100)}%`;
    const facts = [
      session.model && `${session.model} ${session.thinking ?? ""}`.trim(),
      `context ${context}`,
      dollars(session.cost),
    ];
    return {
      head: [
        spread(
          `${theme.strong(`#${room.id}`)} ${theme.dim("›")} ${author(name, name, true)}`,
          `${state}   ${theme.muted(facts.filter(Boolean).join(" · "))}`,
          width,
        ),
        "",
      ],
      body: (w) => [
        ...(items ? conversation(items, w, "manager") : [theme.dim("Loading…")]),
        ...(unavailable ? ["", theme.dim("Session disconnected. Reselect it to retry.")] : []),
      ],
    };
  });
}

/** `45s`, `3m 12s`, `2h 5m`. */
function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The room's sandbox, its work against the commit it opened on, Git work under way, and what the room has cost. */
function roomStatus(room: RoomView): string {
  const mark = { running: theme.green("●"), idle: theme.dim("○"), none: theme.dim("◌") }[room.sandbox];
  return [
    `${mark} ${theme.muted(room.sandbox === "none" ? "no sandbox" : room.sandbox)}`,
    ...(room.diff ? [diffSummary(room.diff)] : []),
    // A report from before the Board restarted: work since then may not show until its VM runs again.
    ...(room.observedAt ? [theme.dim(`as of ${dayLabel(room.observedAt)} ${clock(room.observedAt)}`)] : []),
    ...room.operations.map((operation) => `${spinner()} ${theme.muted(operation)}`),
    theme.muted(dollars(room.cost)),
  ].join("   ");
}

/** `+12 −3 · 4 files`, or `no changes`. */
export function diffSummary({ files, added, removed }: Diff): string {
  if (!files.length) return theme.dim("no changes");
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  return `${theme.green(`+${added}`)} ${theme.red(`−${removed}`)} ${theme.dim(`· ${count}`)}`;
}

/** A line of a session's conversation: a tool call it made. */
type Call = { call: string };

/**
 * Messages like Slack: every author as `◆ name  time`, a few minutes of one author under one header, and a divider
 * between days. The messages of `lead`, who the conversation works for (the coding agent in a room, the manager in a
 * session), have no header. A tool call is one dim line.
 */
function conversation(items: (Message | Call)[], width: number, lead: string): string[] {
  const lines: string[] = [];
  const first = items.find((item): item is Message => "at" in item && !item.notice);
  const spansDays = items.some((item) => "at" in item && !item.notice && first && !sameDay(item.at, first.at));
  let prev: Message | undefined;
  let lastMessageAt: number | undefined;
  for (const item of items) {
    if ("call" in item) {
      lines.push(`  ${theme.dim(`▸ ${item.call}`)}`);
      continue;
    }
    const newDay = !item.notice && spansDays && (lastMessageAt === undefined || !sameDay(lastMessageAt, item.at));
    if (!item.notice) lastMessageAt = item.at;
    if (newDay) {
      if (lines.length) lines.push("");
      lines.push(dayDivider(item.at, width));
    }
    if (item.from === lead) {
      if (lines.length) lines.push("");
      lines.push(...userText(item, width));
    } else {
      const grouped =
        !item.notice && !prev?.notice && !newDay && prev?.from === item.from && item.at - prev.at < GROUP_MS;
      if (!grouped) {
        if (lines.length) lines.push("");
        const time = clock(item.at);
        lines.push(
          `${author(item.from, `◆ ${item.from}`, true)}  ${theme.dim(item.notice ? `created ${dayLabel(item.at)} ${time}` : time)}`,
        );
      }
      lines.push(...messageText(item, width));
    }
    prev = item;
  }
  return lines;
}

function dayDivider(time: number, width: number): string {
  const label = ` ${dayLabel(time)} `;
  const side = theme.line("─".repeat(Math.max(2, Math.floor((width - label.length) / 2))));
  return side + theme.dim(label) + side;
}

/** Entries never change, so each becomes a message once, and keeps its parsed text below. */
const messages = new WeakMap<object, Message | undefined>();

function messageOf(entry: Parameters<typeof parse>[0], answerer?: string): Message | undefined {
  if (!messages.has(entry)) messages.set(entry, parse(entry, answerer));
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
