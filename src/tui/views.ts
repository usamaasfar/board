/** What each section lists, and what the right half shows for the selected item. */
import { Markdown, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ConversationView } from "../contract.ts";
import { ago } from "../format.ts";
import { theme } from "../theme.ts";
import type { Agent, Page, Room, Session, Snapshot, Task } from "../types.ts";
import { author, markdownTheme, spinner, spread, statusGlyph } from "./style.ts";
import { type Item, transcript } from "./transcript.ts";

/** Design: Rooms, Tasks, Agents, Pages, in this order. */
export const SECTIONS = ["Rooms", "Tasks", "Agents", "Pages"] as const;
export type Section = (typeof SECTIONS)[number];

/** One row of the middle list, and what the right half follows when it's selected. */
export interface Row {
  line: (width: number) => string;
  /** A conversation to follow live: a room's manager, a session, or a page's versions. */
  follow?: number;
  /** What the right half shows, given the followed conversation. */
  detail: (width: number, view?: ConversationView) => string[];
}

export function rows(section: Section, ws: Snapshot): Row[] {
  const busy = (conversation: number) => ws.busy.includes(conversation);
  switch (section) {
    case "Rooms":
      return ws.rooms.toReversed().map((room) => roomRow(room, busy(room.conversation), ws));
    case "Tasks":
      return ws.statuses.flatMap((status) =>
        ws.tasks.filter((task) => task.status === status.name).map((task) => taskRow(task, statusGlyph(status.kind))),
      );
    case "Agents":
      return [
        ...ws.sessions.toReversed().map((session) => sessionRow(session, busy(session.conversation))),
        ...[ws.manager, ...ws.agents].map(agentRow),
      ];
    case "Pages":
      return ws.pages.map(pageRow);
  }
}

function roomRow(room: Room, working: boolean, ws: Snapshot): Row {
  const sessions = ws.sessions.filter((session) => session.room === room.id);
  return {
    line: (width) => spread(`${theme.dim(`#${room.id}`)} ${theme.text(room.title)}`, working ? spinner() : "", width),
    follow: room.conversation,
    detail: (width, view) => [
      theme.strong(`#${room.id} ${room.title}`),
      theme.dim(`board/room-${room.id}${sessions.length ? ` · ${sessions.map((s) => s.id).join(", ")}` : ""}`),
      "",
      ...(view ? conversationLines(view, width) : []),
    ],
  };
}

function taskRow(task: Task, glyph: string): Row {
  return {
    line: (width) =>
      spread(`${glyph} ${theme.text(task.title)}`, theme.dim(task.room ? `#${task.room}` : task.id), width),
    detail: (width) => [
      theme.strong(task.title),
      theme.dim(`${task.id} · ${task.status}${task.room ? ` · #${task.room}` : ""} · ${ago(task.updatedAt)}`),
      "",
      ...markdown(task.description || theme.dim("No description."), width),
    ],
  };
}

function sessionRow(session: Session, working: boolean): Row {
  return {
    line: (width) =>
      spread(author(session.id, `${working ? "◆" : "◇"} ${session.id}`), theme.dim(`#${session.room}`), width),
    follow: session.conversation,
    detail: (width, view) => [
      author(session.id),
      theme.dim(`#${session.room} · started ${ago(session.startedAt)} ago`),
      "",
      ...(view ? conversationLines(view, width) : []),
    ],
  };
}

function agentRow(agent: Agent): Row {
  return {
    line: (width) => truncateToWidth(theme.dim(`  ${agent.name}`), width),
    detail: (width) => [
      author(agent.name),
      theme.dim(`${agent.model} · ${agent.thinking}`),
      "",
      ...markdown(agent.role || theme.dim("No role."), width),
    ],
  };
}

function pageRow(page: Page): Row {
  return {
    line: (width) => spread(theme.text(page.path), theme.dim(ago(page.editedAt)), width),
    follow: page.conversation,
    detail: (width, view) => {
      const versions = view?.entries.filter((entry) => entry.kind === "board.page") ?? [];
      const text = (versions.at(-1)?.data as { text?: string } | undefined)?.text ?? "";
      return [theme.dim(`${page.path} · ${page.editedBy} · ${ago(page.editedAt)}`), "", ...markdown(text, width)];
    },
  };
}

/** A conversation: messages behind a bar, answers as markdown, tool calls one row each. */
function conversationLines(view: ConversationView, width: number): string[] {
  const lines = transcript(view).flatMap((item) => itemLines(item, width));
  if (view.docs["pi.live"]?.run) lines.push("", `${spinner()} ${theme.dim("working")}`);
  return lines.length ? lines : [theme.dim("Nothing yet.")];
}

function itemLines(item: Item, width: number): string[] {
  switch (item.kind) {
    case "message": {
      const bar = theme.dim("┃ ");
      return [
        "",
        spread(`${bar}${author(item.from)}`, theme.dim(ago(item.at)), width),
        ...wrapTextWithAnsi(item.text, width - 2).map((line) => bar + theme.text(line)),
      ];
    }
    case "thinking":
      return [theme.dim("· thought")];
    case "text":
      return ["", ...markdown(item.text, width)];
    case "tool": {
      const icon = item.status === "running" ? spinner() : item.status === "ok" ? theme.green("✓") : theme.red("✗");
      return [truncateToWidth(`${icon} ${theme.strong(item.name)}  ${theme.dim(item.summary)}`, width)];
    }
    case "error":
      return wrapTextWithAnsi(theme.red(`✗ ${item.text}`), width);
    case "compacted":
      return [theme.dim("· context compacted")];
  }
}

function markdown(text: string, width: number): string[] {
  return [...new Markdown(text, 0, 0, markdownTheme, { color: theme.text }).render(width)];
}
