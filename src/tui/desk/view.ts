/**
 * Your half of the screen: on top, the sessions whose manager answered and waits for you; below, the open session's
 * conversation with its manager; the input at the bottom. A session is a sandbox, shown as `#4`.
 */
import type { Editor } from "@earendil-works/pi-tui";
import { MANAGER } from "../../config.ts";
import { type Board, type ConversationView, type Sandbox, sessionName } from "../../contract/index.ts";
import { theme } from "../../theme.ts";
import { transcript } from "../../transcript.ts";
import { type Column, RULE, type Scroll, scrollArea } from "../frame.ts";
import { author, icons, invert, spinner } from "../style.ts";
import { ago, spread } from "../text.ts";
import { type TranscriptOptions, transcriptLines } from "../views/transcript.ts";

export interface DeskState {
  board: Board;
  /** The open session's sandbox id. */
  open?: string;
  /** Its manager's conversation, once followed. */
  view?: ConversationView;
  /** Writing the first message of a new session. */
  drafting: boolean;
  /** The first message of a session whose sandbox is being set up. */
  starting?: string;
  /** The picker of every session, for one that isn't waiting. */
  picking: boolean;
  pick: number;
  /** The selected row of the inbox, while you move through it. */
  selected?: number;
  editor: Editor;
  /** Where the open conversation is scrolled. */
  scroll: Scroll;
  options: TranscriptOptions;
}

/** `#4` for `sb-4`. */
const number = (sandbox: Pick<Sandbox, "id">) => `#${sandbox.id.replace(/^sb-/, "")}`;

/** Design: the inbox shows at most this many sessions, the newest; the rest wait in the session list. */
const INBOX = 5;

/**
 * The sessions whose manager answered and you haven't read, newest answer first, at most five; not the open one.
 * Design: the open session is never listed: you're reading it, and its row coming and going as its manager works and
 * answers shifted the whole conversation up and down.
 */
export function inbox(board: Board, open: string | undefined): Sandbox[] {
  const { waiting } = board;
  return board.sandboxes
    .filter((sandbox) => sandbox.id in waiting && sandbox.id !== open)
    .toSorted((a, b) => (waiting[b.id] ?? 0) - (waiting[a.id] ?? 0))
    .slice(0, INBOX);
}

/** Every session, newest first. */
export const allSessions = (board: Board) => board.sandboxes.toSorted((a, b) => b.createdAt - a.createdAt);

/** The manager's session in a sandbox. */
export const managerIn = (board: Board, sandbox: string) =>
  board.sessions.find((session) => session.sandbox === sandbox && session.agent === MANAGER);

export function deskColumn(state: DeskState): Column {
  return {
    width: 0,
    fill: (w, rows) => {
      const waiting = inbox(state.board, state.open);
      const top = waiting.length ? [...waiting.map((s, i) => row(state.board, s, i === state.selected, w)), RULE] : [];
      // Design: the input is pi's editor without its borders, under a rule joined to the frame; the frame's bottom
      // edge closes it. No label: the placeholder says who it goes to.
      const input = [RULE, ...inputLines(state, w)];
      const room = Math.max(0, rows - top.length - input.length);
      const middle = state.picking ? picker(state, w, room) : conversation(state, w, room);
      return [...top, ...middle, ...input];
    },
  };
}

/** `#2  Failed sessions reach you          now`: like an email subject line, nothing else. */
function row(board: Board, sandbox: Sandbox, selected: boolean, width: number): string {
  const line = spread(
    `${theme.dim(number(sandbox).padEnd(4))}${theme.text(sandbox.title)}`,
    theme.dim(ago(board.waiting[sandbox.id] ?? sandbox.createdAt)),
    width,
  );
  return selected ? invert(line, width) : line;
}

function picker(state: DeskState, width: number, rows: number): string[] {
  const { board } = state;
  const lines = [theme.strong("Sessions"), ""];
  allSessions(board).forEach((sandbox, i) => {
    // Design: the spinner while anything in the session works, nothing otherwise; no other marks.
    const working = board.sessions.some((s) => s.sandbox === sandbox.id && board.busy.includes(s.id));
    const line = spread(
      `${i === state.pick ? "›" : " "} ${working ? spinner() : " "} ${theme.dim(number(sandbox).padEnd(4))}${theme.text(sandbox.title)}`,
      theme.dim(ago(sandbox.createdAt).padStart(3)),
      width,
    );
    lines.push(i === state.pick ? invert(line, width) : line);
  });
  if (lines.length === 2) lines.push(theme.dim("  No sessions. ctrl+n starts one."));
  return fill(lines, rows);
}

function conversation(state: DeskState, width: number, rows: number): string[] {
  const { board, open, view, starting, options } = state;
  const manager = open === undefined ? undefined : managerIn(board, open);
  if (starting !== undefined) {
    const bar = theme.dim("┃ ");
    const lines = ["", ...starting.split("\n").map((line) => bar + theme.text(line))];
    return fill([...lines, "", `  ${spinner()} ${theme.dim("setting up a sandbox…")}`], rows);
  }
  if (!manager) {
    const hint = state.drafting ? "Write what you want done." : "↑↓ ⏎ open a waiting session · ctrl+o every session";
    return fill(["", theme.dim(`  ${hint}`)], rows);
  }
  const busy = board.busy.includes(manager.id);
  // Design: one `◆ engineer-2 | working…` line for each of its agents at work, under the conversation; gone when done.
  const agents = board.sessions
    .filter((s) => s.sandbox === open && s.agent !== MANAGER && board.busy.includes(s.id))
    .map(
      (s) => `${author(s.agent, `${icons.working} ${sessionName(s.id)}`, true)} ${spinner()} ${theme.dim("working…")}`,
    );
  // Follows the newest message until scrolled up; a scrollbar shows once it overflows.
  const body = (w: number) =>
    view
      ? [
          "",
          ...transcriptLines(MANAGER, transcript(view), w, options, undefined, busy),
          ...(agents.length ? ["", ...agents] : []),
        ]
      : [];
  return scrollArea(body, width, rows, state.scroll, true);
}

/** Where the editor's drawn cursor ends: everything before it is the cursor and its marker. */
const FAKE_CURSOR_END = "\x1b_pi:/fc\x07";

/** The input: one line, growing as you write. Empty, it shows who it goes to, dim behind the cursor. */
function inputLines(state: DeskState, width: number): string[] {
  const lines = state.editor.render(width - 1).slice(1, -1);
  if (state.editor.getText() === "") {
    const name = state.open
      ? `Message ${number({ id: state.open })}`
      : state.drafting
        ? "Start a session"
        : "ctrl+n to start a session";
    // Keep the editor's cursor (its markers around one cell), then the placeholder.
    const first = lines[0] ?? "";
    const end = first.indexOf(FAKE_CURSOR_END);
    const cursor = end < 0 ? "" : first.slice(0, end + FAKE_CURSOR_END.length);
    lines[0] = `${cursor}${theme.dim(name)}`;
  }
  return lines;
}

function fill(lines: string[], rows: number): string[] {
  return [...lines.slice(0, rows), ...Array(Math.max(0, rows - lines.length)).fill("")];
}
