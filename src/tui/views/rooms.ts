import {
  Markdown,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { RoomView, SessionView } from "../../shared/overview.ts";
import type { ChangesSummary } from "../../shared/sandbox.ts";
import type { Message, QueuedInput, Transcript } from "../../shared/transcript.ts";
import { type Column, detailColumn, type Scroll } from "../frame.ts";
import type { ListViewport } from "../list-viewport.ts";
import { invert, messageTheme, MUTED_OPEN, spinner, textStyles } from "../style.ts";
import { ago, clock, dayLabel, duration, sameDay, spread } from "../text.ts";
import { theme } from "../theme.ts";
import { type Activity, activityLines, type Compaction, compactionLines, timeline } from "./activity.ts";
import { listColumn } from "./list.ts";
import type { WorkerSession } from "./sidebar.ts";

/** Messages from one author this close together share a header. */
const GROUP_MS = 5 * 60_000;

/** How fast the starting sandbox dot blinks. */
const BLINK_MS = 600;

/** The room header's sandbox dot: blinking amber starting, red failed, green running, gray idle. */
export function sandboxDot(sandbox: RoomView["sandbox"]): string {
  switch (sandbox) {
    case "starting":
      return Math.floor(Date.now() / BLINK_MS) % 2 === 0 ? theme.amber("●") : " ";
    case "failed":
      return theme.red("●");
    case "running":
      return theme.green("●");
    default:
      return theme.dim("●");
  }
}

/** `#2 engineer`, or `manager`. */
const sessionName = (session: SessionView) =>
  session.key === "manager" ? "manager" : `#${session.key} ${session.worker}`;

/** Queued message text as one safe line: terminal sequences gone, control runs and whitespace collapsed. */
function flattenQueued(text: string): string {
  return replaceControlCharacters(stripTerminalSequences(text)).replace(/\s+/g, " ").trim();
}

/** Queued message text for expanded lines: terminal sequences and control runs gone, line breaks kept. */
function queuedText(text: string): string {
  return stripTerminalSequences(text).replace(/\r\n?/g, "\n").split("\n").map(replaceControlCharacters).join("\n");
}

/** The dim `↳` preview of a non-empty queue: first text flattened, cut to width, room kept for `+N more`. */
function queuePreview(queued: QueuedInput[], width: number): string {
  const marker = "↳ ";
  const more = queued.length > 1 ? `  +${queued.length - 1} more` : "";
  const text = flattenQueued(queued[0]?.text ?? "");
  const room = width - visibleWidth(marker) - visibleWidth(more);
  if (room > 0) return theme.dim(`${marker}${truncateToWidth(text, room, "…")}${more}`);
  return theme.dim(truncateToWidth(`${marker}${text}${more}`, width, "…"));
}

/** Every queued text in full, in stored order, wrapped under a dim `↳` with a hanging indent. */
function expandedQueueLines(queued: QueuedInput[], width: number): string[] {
  const marker = "↳ ";
  const prefix = width > visibleWidth(marker) ? marker : "";
  const indent = " ".repeat(visibleWidth(prefix));
  const textWidth = Math.max(1, width - visibleWidth(prefix));
  return queued.flatMap((item) => {
    const lines = wrapTextWithAnsi(queuedText(item.text), textWidth);
    return lines.map((line, index) => (line === "" ? "" : theme.dim(`${index === 0 ? prefix : indent}${line}`)));
  });
}

/** A conversation's lines with its queued inputs below them, separated by a blank line when both are present. */
function withQueue(lines: string[], queued: QueuedInput[] | undefined, width: number, expanded: boolean): string[] {
  if (!queued?.length) return lines;
  const queue = expanded ? expandedQueueLines(queued, width) : [queuePreview(queued, width)];
  return [...lines, ...(lines.length ? [""] : []), ...queue];
}

/**
 * The room or session id and title first: the sandbox status and facts are reserved before the title, which is
 * ellipsized to fit. Model and thinking settings appear only when the full title and reserved facts fit with them.
 */
function transcriptHeader(
  id: string,
  title: string,
  session: SessionView | undefined,
  facts: string[],
  width: number,
  sandbox = "",
): string[] {
  const modelId = session?.model;
  const model = modelId?.slice(modelId.indexOf("/") + 1);
  const settings = [model, session?.thinking].filter(Boolean).join(" · ");
  const settingsText = settings ? theme.muted(settings) : "";
  const idWidth = visibleWidth(id);
  const partsWidth = (parts: string[]) =>
    parts.reduce((total, part, index) => total + visibleWidth(part) + (index ? 3 : 0), 0);
  const left = (shownTitle: string, withSettings: boolean) => {
    const text = shownTitle ? `${id} ${shownTitle}` : id;
    return withSettings && settingsText ? `${text} · ${settingsText}` : text;
  };
  const titleTo = (budget: number) => (budget > 0 ? truncateToWidth(title, budget, "…") : "");

  // Compact fallback: the sandbox status cannot sit beside the room id on one row.
  if (sandbox && idWidth + 2 + visibleWidth(sandbox) > width) {
    const full = settingsText ? left(title, true) : "";
    const first = full && visibleWidth(full) <= width ? full : left(titleTo(width - idWidth - 1), false);
    const kept: string[] = [];
    for (const fact of facts) {
      if (visibleWidth(sandbox) + 2 + partsWidth([...kept, fact]) > width) break;
      kept.push(fact);
    }
    return [first, spread(sandbox, kept.join("   "), width)];
  }

  // Reserve the sandbox status and facts first; the title takes what remains.
  let kept: string[] = sandbox ? [sandbox] : [];
  for (const fact of facts) {
    const next = [...kept, fact];
    if (idWidth + 2 + partsWidth(next) <= width) kept = next;
    else break;
  }
  const right = kept.join("   ");
  const reserved = partsWidth(kept);
  const allFacts = kept.length === (sandbox ? 1 : 0) + facts.length;
  const full = allFacts && settingsText ? left(title, true) : undefined;
  const withSettings = full && visibleWidth(full) + (reserved ? 2 + reserved : 0) <= width;
  const shown = withSettings ? full : left(titleTo(width - idWidth - 1 - (reserved ? 2 + reserved : 0)), false);
  return [spread(shown, right, width)];
}

/** Dollars, or a dash when unknown: nothing ran yet, or its model has no prices. */
const dollars = (cost: number | undefined) => (cost === undefined ? "$–" : `$${cost.toFixed(2)}`);

/** `context 12%`, or a dash when unknown. */
const contextUse = ({ context }: SessionView) =>
  `context ${context === undefined ? "–" : `${Math.round(context * 100)}%`}`;

/**
 * Every room: `#n title`, then status, the current working duration or when it was last used, and what it cost.
 * Closed rooms are dim. Design: numbers pad to the widest (`#1 ` vs `#12`), so titles line up; the number is dim.
 */
export function roomList(rooms: RoomView[], selected: number, focused: boolean): Column {
  const digits = Math.max(0, ...rooms.map((room) => String(room.id).length)) + 1;
  const costWidth = Math.max(0, ...rooms.map((room) => dollars(room.cost).length));
  return listColumn(
    rooms,
    selected,
    focused,
    "No rooms",
    (room, width) => {
      const id = `#${room.id}`;
      const number = theme.dim(id.padEnd(digits + 1));
      const title = room.closedAt ? theme.dim(room.title) : theme.text(room.title);
      const n = room.sessions.filter((session) => session.working).length;
      const status = room.closedAt ? "closed" : n ? String(n) : "";
      const cost = dollars(room.cost);
      const since = room.workingSince;
      const when =
        !room.closedAt && room.working && since !== undefined ? duration(Date.now() - since) : ago(room.activeAt);
      const timedCost = `${when.padStart(3)}  ${cost.padStart(costWidth)}`;
      // Keep the title identifiable and the cost legible before adding status or time.
      const minTitle = Math.min(visibleWidth(title), 8);
      const numberWidth = digits + 1;
      const right =
        [`${status}  ${timedCost}`, timedCost, cost].find(
          (facts) => visibleWidth(facts) + 2 + numberWidth + minTitle <= width,
        ) ?? cost;
      return spread(`${number}${title}`, theme.dim(right), width);
    },
    { foot: { render: (width) => roomTotals(rooms, width), flush: true } },
  );
}

const compactTokens = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Counts and usage for all rooms in the list, even when some are scrolled out of view. */
function roomTotals(rooms: RoomView[], width: number): string[] {
  const closed = rooms.filter((room) => room.closedAt).length;
  const tokens = rooms.reduce((sum, room) => sum + room.tokens, 0);
  const cost = rooms.every((room) => room.cost !== undefined)
    ? rooms.reduce((sum, room) => sum + (room.cost ?? 0), 0)
    : undefined;
  const counts = `${rooms.length - closed} open · ${closed} closed`;
  const usage = `${compactTokens.format(tokens).replace("K", "k")} tokens · ${dollars(cost)}`;
  // The frame gives a flush footer the full column width; keep the divider flush and the totals inside its margins.
  const inner = Math.max(0, width - 2);
  const left = counts.length + usage.length + 2 <= inner ? counts : counts.replace(" · ", " ");
  return [theme.line("─".repeat(Math.max(0, width))), ` ${spread(theme.dim(left), theme.dim(usage), inner)} `];
}

export interface RoomDetail {
  room: RoomView;
  transcript?: Transcript;
  /** The selected session, while the Workers list has focus. */
  selected?: number;
  workers: ListViewport;
  unavailable: boolean;
  scroll: Scroll;
  focused: boolean;
  /** Whether finished runs show their activity in full (`a`). */
  expanded: boolean;
  /** Whether the queue shows every queued message in full (`e`). */
  queueExpanded: boolean;
  /** The room's last known change summary, shared with its Changes view. */
  changes?: ChangesSummary;
}

/**
 * A room as a conversation, live, under its header: what the coding agent and the sessions sent its manager, the
 * manager's activity, and its answers. Its Workers list sits at the bottom.
 */
export function roomDetail({
  room,
  transcript,
  selected,
  workers,
  unavailable,
  scroll,
  focused,
  expanded,
  queueExpanded,
  changes,
}: RoomDetail): Column {
  const working = room.sessions[0]?.working;
  return detailColumn(scroll, focused, (width) => {
    const items = transcript && timeline(transcript, "manager");
    // The transcript and overview arrive independently; live activity labels itself even if the overview lags.
    const liveActivity = items?.some((item) => "steps" in item && item.live);
    return {
      head: [
        ...transcriptHeader(
          theme.strong(`#${room.id}`),
          theme.strong(room.title),
          room.sessions[0],
          roomFacts(room),
          width,
          sandboxStatus(room, changes),
        ),
        "",
      ],
      body: (w) => {
        const conversationLines = items
          ? conversation(items, w, "coding agent", expanded, managerWorking)
          : [theme.dim("Loading…")];
        const lines = [...conversationLines, ...(working && !liveActivity ? ["", managerWorking()] : [])];
        return [
          ...withQueue(lines, transcript?.queued, w, queueExpanded),
          ...(unavailable ? ["", theme.dim("Room disconnected. Reselect it to retry.")] : []),
        ];
      },
      anchorLine: transcriptAnchorLine,
      foot: (rows) => ({
        lines: workerList(room.sessions.slice(1), selected, width, rows, workers),
        wheel: workers.wheel,
      }),
    };
  });
}

/**
 * Each session as one row: its name, what it's doing now, and how long it has worked and what it cost. Finished ones
 * fold into one line with what they cost together, unless the list has focus.
 */
function workerList(
  sessions: SessionView[],
  selected: number | undefined,
  width: number,
  rows: number,
  viewport: ListViewport,
): string[] {
  if (!sessions.length || rows < 2) return [];
  const shown = selected === undefined ? sessions.filter((session) => session.working) : sessions;
  const done = sessions.filter((session) => !shown.includes(session));
  const lines = shown.map((session, i) => {
    const line = sessionRow(session, width - 3);
    const last = i === shown.length - 1 && !done.length;
    return theme.line(last ? "╰─ " : "├─ ") + (i === selected ? invert(line, width - 3) : line);
  });
  const total = done.every((session) => session.cost !== undefined)
    ? done.reduce((sum, session) => sum + (session.cost ?? 0), 0)
    : undefined;
  if (done.length)
    lines.push(
      theme.line("╰─ ") +
        spread(`${theme.green("✓")} ${theme.dim(`${done.length} done`)}`, theme.dim(dollars(total)), width - 3),
    );
  const header = rows >= 4 ? ["", theme.muted("Workers")] : [theme.muted("Workers")];
  // Keep some transcript visible when the Workers list itself overflows.
  const capacity =
    lines.length + header.length < rows ? lines.length : Math.max(1, Math.floor((rows - header.length) / 2));
  return [...header, ...viewport.view(lines, selected ?? 0, capacity)];
}

/** Every session of one worker, each under its room's number. */
export function sessionList(items: WorkerSession[], selected: number, focused: boolean): Column {
  return listColumn(items, selected, focused, "No sessions", ({ room, session }, width) =>
    sessionRow(session, width, theme.dim(`#${room.id} › `)),
  );
}

/** A session as one row: its name, what it's doing now, and how long it has worked and what it cost. */
function sessionRow(session: SessionView, width: number, before = ""): string {
  const { working, brief, doing, cost } = session;
  const facts = [working && brief && duration(Date.now() - brief.at), dollars(cost)];
  const mark = working ? spinner() : theme.green("✓");
  const name = sessionName(session);
  return spread(
    `${mark} ${before}${theme.strong(name)}  ${theme.dim(working ? (doing ?? "thinking…") : "")}`,
    theme.dim(facts.filter(Boolean).join(" · ")),
    width,
  );
}

/**
 * A session as a conversation, live: the manager's messages to it behind the bar, its activity, and its answers under
 * its name. Its model, thinking, context use and cost head it.
 */
export function sessionDetail(
  room: RoomView,
  session: SessionView,
  transcript: Transcript | undefined,
  unavailable: boolean,
  scroll: Scroll,
  focused: boolean,
  expanded: boolean,
  queueExpanded: boolean,
): Column {
  const name = sessionName(session);
  return detailColumn(scroll, focused, (width) => {
    const items = transcript && timeline(transcript, name);
    const state = session.working ? `${spinner()} ${theme.muted("working")}` : theme.dim("idle");
    return {
      head: [
        ...transcriptHeader(
          `${theme.strong(`#${room.id}`)} ${theme.dim("›")}`,
          theme.strong(`${session.key}-${session.worker}`),
          session,
          [state, theme.muted(contextUse(session)), theme.muted(dollars(session.cost))],
          width,
        ),
        "",
      ],
      body: (w) => {
        const conversationLines = items ? conversation(items, w, "manager", expanded) : [theme.dim("Loading…")];
        return [
          ...withQueue(conversationLines, transcript?.queued, w, queueExpanded),
          ...(unavailable ? ["", theme.dim("Session disconnected. Reselect it to retry.")] : []),
        ];
      },
      anchorLine: transcriptAnchorLine,
    };
  });
}

/** Design: the sandbox dot shows its state; the last known count sits beside it. */
function sandboxStatus(room: RoomView, changes?: ChangesSummary): string {
  const count = changes ? ` ${theme.dim("·")} ${diffSummary(changes)}` : "";
  return `${sandboxDot(room.sandbox)} ${theme.muted("Sandbox")}${count}`;
}

/** Git work under way, the manager's context, and what the room has cost. */
function roomFacts(room: RoomView): string[] {
  const manager = room.sessions[0];
  return [
    ...room.operations.map((operation) => `${spinner()} ${theme.muted(operation)}`),
    ...(manager && !room.closedAt ? [theme.muted(contextUse(manager))] : []),
    theme.muted(dollars(room.cost)),
  ];
}

/** `+12 −3`: a file's or room's added and removed line counts. */
export const diffCounts = ({ added, removed }: Pick<ChangesSummary, "added" | "removed">): string =>
  `${theme.green(`+${added}`)} ${theme.red(`−${removed}`)}`;

/** `+12 −3 · 4 files` (`1 file` when singular), or `no changes`. */
export function diffSummary({ files, added, removed }: ChangesSummary): string {
  if (!files) return theme.dim("no changes");
  const count = `${files} ${files === 1 ? "file" : "files"}`;
  return `${diffCounts({ added, removed })} ${theme.dim(`· ${count}`)}`;
}

const managerWorking = () => `${spinner()} ${theme.text("manager")} ${theme.dim("is working")}`;

/**
 * Messages like Slack: every author as `◆ name  time`, a few minutes of one author under one header, and a divider
 * between days. The messages of `lead`, who the conversation works for (the coding agent in a room, the manager in a
 * session), have no header. A run's activity sits between the message it answers and its answer.
 */
function conversation(
  items: (Message | Activity | Compaction)[],
  width: number,
  lead: string,
  expanded: boolean,
  liveLabel?: () => string,
): string[] {
  const lines: string[] = [];
  const first = items.find((item): item is Message => "at" in item && !item.notice);
  const spansDays = items.some((item) => "at" in item && !item.notice && first && !sameDay(item.at, first.at));
  let prev: Message | undefined;
  let lastMessageAt: number | undefined;
  for (const item of items) {
    if (!("at" in item)) {
      if (lines.length) lines.push("");
      if ("steps" in item && item.live && liveLabel) {
        lines.push(liveLabel(), ...activityLines(item, width - 2, expanded).map((line) => `  ${line}`));
      } else {
        lines.push(...("steps" in item ? activityLines(item, width, expanded) : compactionLines(item, width)));
      }
      prev = undefined;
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
          `${theme.strong(`◆ ${item.from}`)}  ${theme.dim(item.notice ? `created ${dayLabel(item.at)} ${time}` : time)}`,
        );
      }
      lines.push(...messageText(item, width));
    }
    prev = item;
  }
  return lines;
}

/** The user-message bar repeats on each wrapped line; date rules stretch with the column. */
function transcriptAnchorLine(line: string): string {
  return line.replace(/^┃ /, "").replace(/^─+(.*?)─+$/, "$1");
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
  // Mentions are bold after wrapping, so a style never splits across lines; gray resumes after each.
  return text.render(width).map((line) => line.replace(/@[\w-]+/g, (at) => theme.strong(at) + MUTED_OPEN));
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
