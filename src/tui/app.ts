import {
  type Component,
  decodePrintableKey,
  type KeyId,
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { tilde } from "../config/paths.ts";
import type { BoardView, RoomView, SessionView } from "../shared/overview.ts";
import { type PageContent, type PageNode, pageNode, pagesUnder } from "../shared/pages.ts";
import {
  type ChangesState,
  type ChangesSummary,
  type Diff,
  type FileChange,
  sameFileChange,
  type SandboxPath,
  summarizeChanges,
} from "../shared/sandbox.ts";
import type { Task } from "../shared/tasks.ts";
import type { Transcript } from "../shared/transcript.ts";
import { type Board, Connection, type Detail, type Followed } from "./connection.ts";
import { type Column, renderFrame, type Scroll, scrollBy, scrollEnd, scrollTop } from "./frame.ts";
import { ListViewport } from "./list-viewport.ts";
import { SPINNER_INTERVAL_MS } from "./style.ts";
import { clamp, spread } from "./text.ts";
import { theme } from "./theme.ts";
import { changeDetail, type ChangeDetailState } from "./views/diff.ts";
import { pageDetail, pageList } from "./views/pages.ts";
import { roomDetail, roomList, sessionDetail, sessionList } from "./views/rooms.ts";
import { changesHeader, changesList, folderEntries, sandboxesList, sandboxFile, sandboxList } from "./views/sandbox.ts";
import {
  sandboxRooms,
  type Section,
  sections,
  sidebarColumn,
  type WorkerSession,
  workerSessions,
} from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";

/** The sidebar, the middle list, the detail on the right, a room's Workers list under it, or its sandbox's rows. */
type Focus = "sidebar" | "list" | "detail" | "workers" | "files";

/**
 * A room's sandbox, open in place of its conversation: the folder shown, the folders above it, and an open file; or,
 * with `changes`, the selected one of the room's changed files.
 */
interface Files {
  /** The room whose sandbox it is. */
  room: number;
  dir: string;
  item: number;
  up: { dir: string; item: number }[];
  open?: string;
  changes?: number;
  /** The selected changed file's path, kept while the changes view stays open. */
  changePath?: string;
  /** Whether diffs show the unchanged lines between their changes (`e`). */
  full?: boolean;
  /** Where focus returns when the sandbox closes, as it was when opened from a list or pane. */
  returnFocus?: Focus;
}

/** A sidebar entry by identity, so a place in history survives sections being rebuilt. */
type SectionRef =
  | { kind: "rooms" }
  | { kind: "sandboxes" }
  | { kind: "room"; room: number }
  | { kind: "status"; status: string }
  | { kind: "page"; path: string }
  | { kind: "worker"; name: string };

function sectionRef(section: Section): SectionRef {
  switch (section.kind) {
    case "rooms":
      return { kind: "rooms" };
    case "sandboxes":
      return { kind: "sandboxes" };
    case "room":
      return { kind: "room", room: section.room.id };
    case "status":
      return { kind: "status", status: section.status.name };
    case "page":
      return { kind: "page", path: section.path };
    case "worker":
      return { kind: "worker", name: section.name };
  }
}

function sameSection(section: Section, ref: SectionRef): boolean {
  const other = sectionRef(section);
  return JSON.stringify(other) === JSON.stringify(ref);
}

/** A place on screen: what is selected, focused and open, exactly as `-` returns to it. */
interface Place {
  section: SectionRef;
  focus: Focus;
  item: number;
  /** The selected row's stable identity, when it has one. */
  itemKey?: string;
  inside: { path: string; item: number }[];
  worker: number;
  workerKey?: number;
  opened?: number;
  files?: Files;
  pageJump?: string;
  scroll: Scroll;
}

const copyFiles = (files: Files | undefined): Files | undefined =>
  files && {
    room: files.room,
    dir: files.dir,
    item: files.item,
    up: files.up.map((folder) => ({ ...folder })),
    ...(files.open !== undefined && { open: files.open }),
    ...(files.changes !== undefined && { changes: files.changes }),
    ...(files.changePath !== undefined && { changePath: files.changePath }),
    ...(files.full !== undefined && { full: files.full }),
    ...(files.returnFocus !== undefined && { returnFocus: files.returnFocus }),
  };

/** What makes two places different for history: where you are, not where you scrolled or expanded. */
function placeShape(place: Place): string {
  const { files } = place;
  return JSON.stringify({
    section: place.section,
    focus: place.focus,
    item: place.item,
    itemKey: place.itemKey,
    inside: place.inside,
    worker: place.worker,
    workerKey: place.workerKey,
    opened: place.opened,
    pageJump: place.pageJump,
    files: files && {
      room: files.room,
      dir: files.dir,
      item: files.item,
      up: files.up,
      open: files.open,
      changes: files.changes,
      changePath: files.changePath,
      returnFocus: files.returnFocus,
    },
  });
}

const wrapped = (index: number, length: number) => ((index % length) + length) % length;

/** Whether a room's sandbox has been removed: it is expired, or closed without one. */
const sandboxRemoved = (room: RoomView): boolean =>
  room.expired === true || (room.closedAt !== undefined && room.sandbox === "none");

const HELP_GROUPS: { heading: string; rows: [key: string, action: string][] }[] = [
  {
    heading: "Navigate",
    rows: [
      ["↑ / ↓ or k / j", "Select or scroll; PageUp/PageDown scroll help"],
      ["→, Enter or l", "Open the selection"],
      ["←, Esc or h", "Go back or up a level"],
      ["Tab / Shift+Tab", "Move to the next or previous pane"],
      ["[ / ]", "Previous or next sibling detail"],
      ["-", "Toggle the previous place"],
      ["a", "Show or hide conversation activity"],
      ["e", "Expand or collapse changes or queued messages"],
      ["Ctrl+R", "Refresh the open sandbox files or changes"],
    ],
  },
  {
    heading: "Sections",
    rows: [
      ["r", "Rooms; repeat to cycle open rooms"],
      ["t", "Tasks; first populated status, then cycles statuses"],
      ["p", "Pages; repeat to cycle top-level pages"],
      ["w", "Workers; repeat to cycle workers"],
      ["s", "Current room sandbox, or the Sandboxes list"],
      ["d", "Current room changes"],
    ],
  },
  {
    heading: "Jump and quit",
    rows: [
      ["/", "Jump to a room (14), task (t-6), page path (architecture/board) or worker (engineer)"],
      ["Backspace", "Delete the last character in the jump prompt"],
      ["?", "Show this help"],
      ["q or Ctrl+C", "Quit the viewer, leaving the Board running"],
    ],
  },
];

/** The `?` key list, wrapped to `width`: every key the viewer handles. */
function helpLines(spaced: boolean, width: number): string[] {
  const stacked = width < 40;
  const keyWidth = Math.min(19, Math.max(15, Math.floor((width - 4) * 0.35)));
  const lines: string[] = [];
  const addRow = (key: string, action: string) => {
    if (stacked) {
      lines.push(`  ${theme.muted(key)}`);
      const actionWidth = Math.max(1, width - 4);
      for (const line of wrapTextWithAnsi(theme.text(action), actionWidth)) lines.push(`    ${line}`);
      return;
    }
    const prefix = `  ${theme.muted(key.padEnd(keyWidth))} `;
    const continuation = " ".repeat(visibleWidth(prefix));
    const actionWidth = Math.max(1, width - visibleWidth(prefix));
    wrapTextWithAnsi(theme.text(action), actionWidth).forEach((line, index) => {
      lines.push(index === 0 ? prefix + line : continuation + line);
    });
  };
  HELP_GROUPS.forEach((group, index) => {
    if (spaced && index) lines.push("");
    lines.push(theme.strong(group.heading));
    for (const [key, action] of group.rows) addRow(key, action);
  });
  return lines;
}

/** Whether a character can be typed into the one-line prompt. */
const isPrintable = (char: string) => {
  const code = char.codePointAt(0) ?? 0;
  return code >= 32 && code !== 127;
};

/** What a key or a bracketed paste types into the jump prompt, without terminal sequences or control characters. */
function printableText(data: string): string | undefined {
  // A paste arrives whole between its markers: keep its printable text, dropping any terminal sequences it carried.
  if (data.startsWith("\u001b[200~") && data.endsWith("\u001b[201~"))
    return [...stripTerminalSequences(data.slice(6, -6))].filter(isPrintable).join("");
  const decoded = decodePrintableKey(data);
  if (decoded !== undefined) return decoded;
  if (data.startsWith("\u001b")) return undefined;
  return [...data].every(isPrintable) ? data : undefined;
}

/**
 * The whole screen, view only. Owns what is selected and focused, turns keys into changes of both, and tells its
 * connection which detail the selection shows.
 * Design: navigation drops first when space is tight; the focused pane remains readable.
 */
export class App implements Component {
  // The full-screen TUI would otherwise take PageUp/PageDown for its own viewport, which the viewer draws itself.
  readonly capturesViewportInput = true;
  private board: BoardView | undefined;
  // Design: the TUI opens on the first worker's sessions with the list focused, so `↑↓` work at once.
  private focus: Focus = "list";
  private section = 0;
  private item = 0;
  /** In a page section: the pages `→` went into below the top-level one, and the row each was on, for `←`. */
  private inside: { path: string; item: number }[] = [];
  /** In a room: the selected row of its Workers list, and the session opened from it in place of the manager. */
  private worker = 0;
  private opened: number | undefined;
  /** The current room's sandbox, while it is open (`s`). */
  private files: Files | undefined;
  /** Where `-` returns to; `-` swaps it with where you are now. */
  private previous: Place | undefined;
  /** The `/` jump prompt's text, while it is open. */
  private prompt: string | undefined;
  /** What Enter last failed to find, so the prompt says so until the text changes. */
  private missed: string | undefined;
  /** Whether the `?` key list is showing, and how far down it has been scrolled. */
  private help = false;
  private helpScroll = 0;
  /** A top-level page selected by path in the jump prompt, when its section would otherwise select a child. */
  private pageJump: string | undefined;
  /** Whether `t` is cycling task statuses rather than starting at the first populated one. */
  private cyclingTasks = false;
  /** Whether finished runs show their activity in full (`a`), in every conversation. */
  private expanded = false;
  /** Whether a conversation's queued inputs show in full (`e`). */
  private queueExpanded = false;
  /** The detail's scrolling part. */
  private scroll: Scroll = scrollEnd();
  private readonly sidebarViewport = new ListViewport();
  private readonly listViewport = new ListViewport();
  private readonly workersViewport = new ListViewport();
  private readonly filesViewport = new ListViewport();
  private readonly connection: Connection;
  /** The last successful change summary per room, kept in memory only for this TUI session. */
  private readonly lastChanges = new Map<number, ChangesSummary>();
  /** The explicitly opened room whose shared live changes state follows while it stays rendered. */
  private observed: number | undefined;
  /** How the observed room is being observed: a live watcher for an open room, or a closed room's one snapshot. */
  private observedMode: "live" | "oneshot" | undefined;
  /** Selected changed file key and bounded mismatch retry bookkeeping for its patch. */
  private selectedPatchKey: string | undefined;
  private patchRetry: { key: string; count: number } | undefined;
  private lastHandledPatch: string | undefined;
  private wheelRegions: { x: number; y: number; width: number; rows: number; wheel: (step: number) => void }[] = [];
  private ticker?: ReturnType<typeof setInterval>;

  constructor(
    private readonly tui: TUI,
    private readonly target: Board,
    private readonly quit: () => void,
  ) {
    this.connection = new Connection(target, {
      board: (board) => this.show(board),
      changed: () => this.detailChanged(),
    });
  }

  start(): void {
    void this.connection.open();
    // Spinners turn and a starting sandbox dot blinks only while something is busy.
    this.ticker = setInterval(() => {
      if (
        !this.connection.disconnected &&
        this.board?.rooms.some((room) => room.working || room.sandbox === "starting")
      )
        this.tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.ticker);
    this.connection.close();
  }

  invalidate(): void {}

  render(width: number): string[] {
    this.wheelRegions = [];
    const board = this.board;
    const section = this.current();
    const modal = board && (this.help || this.prompt !== undefined);
    if (this.connection.disconnected && !modal)
      return [truncateToWidth(`Disconnected from ${this.target.name}. Reconnecting… (q to quit)`, width)];
    if (!board || !section) return [];
    if (this.help) return this.renderHelp(board, width);
    // Budget interiors, not screen-size categories. The navigation column goes first unless focused.
    const sidebarMin = 24;
    const listMin = 31;
    const detailMin = 37;
    const fitsListAndDetail = width >= listMin + detailMin + 7;
    const changes = this.files?.changes;
    const changesRoom = changes !== undefined ? this.sandboxRoom() : undefined;
    const summary = changesRoom && this.changesSummaryFor(changesRoom);
    const change = changesRoom && this.selectedChange();
    const [first, detail] =
      changesRoom && changes !== undefined
        ? this.changeColumns(changesRoom, changes, summary, change)
        : this.columns(board, section);
    if (!first) return [];
    const viewport = this.files ? this.filesViewport : this.listViewport;
    const panel = "render" in first ? { ...first, viewport } : first;

    const sidebarWidth = Math.min(30, Math.max(sidebarMin, Math.floor(width / 4)));
    const listWidth = Math.min(40, Math.max(listMin, Math.floor(width / 3)));
    let showSidebar = false;
    let showPanel = false;
    let showDetail = false;
    if (detail) {
      if (width >= sidebarMin + listMin + detailMin + 10) {
        showSidebar = showPanel = showDetail = true;
      } else if (this.focus === "sidebar") {
        showSidebar = true;
        showPanel = width >= sidebarMin + detailMin + 7;
      } else if (fitsListAndDetail) {
        showPanel = showDetail = true;
      } else if (this.focus === "detail") showDetail = true;
      else showPanel = true;
    } else if (width >= sidebarMin + detailMin + 7) {
      showSidebar = showPanel = true;
    } else if (this.focus === "sidebar") showSidebar = true;
    else showPanel = true;

    // Divide only the space left after every visible neighbor has its minimum.
    const side =
      showSidebar && (showPanel || showDetail)
        ? Math.min(sidebarWidth, width - 7 - (showDetail && showPanel ? listMin + detailMin + 3 : detailMin))
        : Math.max(0, width - 4);
    const list =
      showPanel && showDetail ? Math.min(listWidth, width - 7 - (showSidebar ? side + 3 : 0) - detailMin) : 0;
    const sidebar = sidebarColumn(
      board,
      sections(board),
      this.section,
      this.focus === "sidebar",
      side,
      this.sidebarViewport,
    );
    const columns: Column[] = [];
    if (showSidebar) columns.push({ ...sidebar, width: side });
    if (showPanel) columns.push({ ...panel, width: list });
    if (showDetail && detail) columns.push(detail);

    // Pages and Tasks prose stop at a readable width; conversations, Files and patches use the whole pane.
    if (
      !this.files &&
      (section.kind === "page" || section.kind === "status") &&
      (showDetail || (showPanel && !detail)) &&
      columns.length
    ) {
      const last = columns[columns.length - 1];
      if (last && "fill" in last) {
        const fill = last.fill;
        columns[columns.length - 1] = { ...last, fill: (w, rows, wheel) => fill(Math.min(w, 90), rows, wheel) };
      }
    }
    const heading = changesRoom && (showPanel || showDetail) ? changesRoom : undefined;
    const frame = renderFrame(columns, width, this.tui.terminal.rows - 1, {
      title: `${theme.strong(`${board.name.charAt(0).toUpperCase()}${board.name.slice(1)}`)} ${theme.dim("·")} ${theme.muted(tilde(board.cwd))}`,
      ...(heading && {
        header: {
          from: showSidebar ? 1 : 0,
          render: (w: number) => changesHeader(heading, summary, w),
        },
      }),
      registerWheel: (x, y, width, rows, wheel) => this.wheelRegions.push({ x, y, width, rows, wheel }),
    });
    const footer = this.prompt !== undefined ? this.promptLine(width) : ` ${this.keys(section, width)}`;
    return [...frame, footer].map((line) => truncateToWidth(line, width, ""));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.prompt !== undefined || this.help) return undefined;
    if (event.type !== "wheel" || !event.wheelDelta) return undefined;
    const region = this.wheelRegions.find(
      ({ x, y, width, rows }) => event.x >= x && event.x < x + width && event.y >= y && event.y < y + rows,
    );
    if (!region) return undefined;
    region.wheel(event.wheelDelta);
    return { handled: true, render: true };
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));
    if (this.prompt !== undefined) {
      this.promptInput(data, is);
      return;
    }
    if (this.help) {
      if (is("?", "escape")) {
        this.help = false;
        this.helpScroll = 0;
        this.tui.requestRender();
      } else if (is("q", "ctrl+c")) this.quit();
      else if (is("up", "k")) this.scrollHelp(-1);
      else if (is("down", "j")) this.scrollHelp(1);
      else if (is("pageUp")) this.scrollHelp(-this.helpPage());
      else if (is("pageDown")) this.scrollHelp(this.helpPage());
      return;
    }
    if (!is("t")) this.cyclingTasks = false;
    if (is("q", "ctrl+c")) {
      this.quit();
      return;
    }
    if (!this.board) return;
    if (is("/")) {
      this.prompt = "";
      this.tui.requestRender();
      return;
    }
    if (is("?")) {
      this.help = true;
      this.helpScroll = 0;
      this.tui.requestRender();
      return;
    }
    if (is("-")) {
      this.togglePrevious();
      return;
    }

    const before = this.capture();
    const beforeFocus = this.focus;
    if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("right", "l", "enter")) this.forward();
    else if (is("left", "h", "escape")) this.back();
    else if (is("[")) this.sibling(-1);
    else if (is("]")) this.sibling(1);
    else if (is("r")) this.shortcutRooms();
    else if (is("t")) this.shortcutTasks();
    else if (is("p")) this.shortcutPages();
    else if (is("w")) this.shortcutWorkers();
    else if (is("s")) this.shortcutSandbox();
    else if (is("d")) this.shortcutChanges();
    else if (is("a") && this.showsConversation()) this.expanded = !this.expanded;
    else if (is("e")) this.toggleExpand();
    else if (is("ctrl+r")) this.refreshInspection();
    else if (is("tab")) this.cycleFocus(1);
    else if (is("shift+tab")) this.cycleFocus(-1);
    else return;
    this.record(before);
    if (beforeFocus !== this.focus) {
      this.focusedList()?.follow();
      // The focused and collapsed Workers lists have different rows.
      if (beforeFocus === "workers") this.workersViewport.follow();
    }
    this.followSelected();
    this.syncObservation();
    this.tui.requestRender();
  }

  // ── columns ────────────────────────────────────────────────────────────────

  /** The panels for the selected sidebar entry outside of Changes. */
  private columns(board: BoardView, section: Section): Column[] {
    const listFocused = this.focus === "list";
    const focused = this.focus === "detail";
    const followed = this.current() && this.live();
    const unavailable = Boolean(followed?.unavailable);
    switch (section.kind) {
      case "status": {
        const tasks = board.tasks.filter((task) => task.status === section.status.name);
        const { kind } = section.status;
        return [
          taskList(tasks, kind, this.item, listFocused, section.status.name),
          taskDetail({ task: tasks[this.item], kind, scroll: this.scroll, focused }),
        ];
      }
      case "rooms": {
        // Design: the Rooms header shows all rooms on the right; opening one replaces the list with its conversation.
        const rooms = this.allRooms();
        const room = this.files ? this.sandboxRoom() : rooms[this.item];
        if ((focused || this.focus === "workers" || this.files || this.sidebarShowsRoom(room)) && room)
          return this.roomColumns(room, followed, unavailable, focused);
        return [roomList(rooms, this.item, listFocused)];
      }
      case "room": {
        // Design: no list for a room; the right is its manager's conversation, or a session opened from its Workers list.
        const room = this.files ? this.sandboxRoom() : section.room;
        return room ? this.roomColumns(room, followed, unavailable, focused) : [];
      }
      case "worker": {
        // Like Rooms: the worker's sessions, or the selected one's conversation in their place.
        const found = this.workerSession();
        if (focused && found)
          return [
            sessionDetail(
              found.room,
              found.session,
              followed?.value as Transcript | undefined,
              unavailable,
              this.scroll,
              focused,
              this.expanded,
              this.queueExpanded,
            ),
          ];
        return [sessionList(workerSessions(board, section.name), this.item, listFocused)];
      }
      case "sandboxes": {
        // Like Rooms: the list, or the selected sandbox in its place.
        const room = this.sandboxRoom();
        if (this.files && room) return this.roomColumns(room, followed, unavailable, focused);
        return [sandboxesList(sandboxRooms(board), this.item, listFocused)];
      }
      case "page":
        return [
          pageList(this.pageNodes(), this.pageJump ? -1 : this.item, listFocused),
          pageDetail(
            this.selectedPage(),
            board.pages,
            followed?.value as PageContent | undefined,
            this.scroll,
            focused,
          ),
        ];
    }
  }

  /** Every room: open ones, then closed ones, each newest first. */
  private allRooms(): RoomView[] {
    return (this.board?.rooms ?? []).toSorted((a, b) => Number(!!a.closedAt) - Number(!!b.closedAt) || b.id - a.id);
  }

  /**
   * A room as its manager's conversation with its Workers list, or as the session opened from that list; or its
   * sandbox folder or file.
   */
  private roomColumns(room: RoomView, followed: Followed | undefined, unavailable: boolean, focused: boolean) {
    if (this.files) {
      const { open, dir, item } = this.files;
      const value = followed?.value;
      const error = followed?.error;
      const starting = this.starting(room, followed);
      const folder = value as SandboxPath | undefined;
      if (open) return [sandboxFile(room, open, folder, error, starting, this.scroll, focused)];
      return [sandboxList(room, dir, folder, error, starting, item, this.focus === "files", this.filesViewport)];
    }
    const transcript = followed?.value as Transcript | undefined;
    const opened = this.people(room).find((session) => session.key === this.opened);
    if (opened)
      return [
        sessionDetail(room, opened, transcript, unavailable, this.scroll, focused, this.expanded, this.queueExpanded),
      ];
    return [
      roomDetail({
        room,
        transcript,
        ...(this.focus === "workers" && { selected: this.worker }),
        workers: this.workersViewport,
        unavailable,
        scroll: this.scroll,
        focused,
        expanded: this.expanded,
        queueExpanded: this.queueExpanded,
        changes: this.changesSummaryFor(room),
      }),
    ];
  }

  /** Changes puts the list and its selected patch side by side under the frame's room heading. */
  private changeColumns(
    room: RoomView,
    selected: number,
    summary: ChangesSummary | undefined,
    change: FileChange | undefined,
  ): Column[] {
    const diff = this.currentDiff(room.id);
    const follow = this.connection.changesFollow();
    const state = follow?.room === room.id ? follow : undefined;
    const starting = Boolean(state?.loading && !state.value && room.sandbox !== "running");
    const placeholder = sandboxRemoved(room)
      ? "Sandbox was removed"
      : diff || summary?.files === 0
        ? "No changes"
        : (state?.error ?? (starting ? "Starting sandbox…" : "Loading…"));
    const list = changesList(diff, selected, this.focus === "files", placeholder);
    return change
      ? [
          list,
          changeDetail(
            change,
            this.changeDetailState(room, change),
            this.scroll,
            this.focus === "detail",
            this.files?.full === true,
          ),
        ]
      : [list];
  }

  /** Only the keys that work where the focus is, keeping whole hints and always keeping Quit. */
  private keys(section: Section, width: number): string {
    const key = (k: string, label: string) => `${theme.muted(k)} ${theme.dim(label)}`;
    const hints: { text: string; drop: number | null }[] = [];
    const add = (k: string, label: string, drop: number | null = 25) => hints.push({ text: key(k, label), drop });
    if (this.focus === "sidebar") {
      add("↑↓", "Select");
      add("→", "Open");
    } else if (this.focus === "list") {
      const page = section.kind === "page" ? this.pageNodes()[this.item] : undefined;
      const sandbox = section.kind === "sandboxes" && this.sandboxRoom();
      const open = page?.below || sandbox ? "Open" : "Read";
      add("↑↓", "Select");
      if (this.hasDetail() || sandbox) add("→", open);
      add("←", this.inside.length ? "Up" : "Back");
    } else if (this.focus === "workers") {
      add("↑↓", "Select");
      add("→", "Open");
      if (this.currentRoom()) add("s", "Sandbox");
      if (this.currentRoom()) add("d", "Changes");
      add("←", "Back");
    } else if (this.focus === "files") {
      const changes = this.files?.changes !== undefined;
      const room = this.sandboxRoom();
      const change = this.selectedChange();
      const rows = changes ? (this.currentDiff(room?.id)?.files.length ?? 0) : this.fileRows().length;
      if (rows > 0) add("↑↓", "Select");
      if (changes) {
        if (change) add("→", "Read");
        if (change) add("e", this.files?.full ? "Collapse" : "Expand", 55);
      } else if (this.fileRows()[this.files?.item ?? 0]) add("→", "Open");
      if (this.currentRoom()) add("d", changes ? "Files" : "Changes", 35);
      add("ctrl+r", "Refresh", 70);
      add("←", changes ? "Files" : this.files?.up.length ? "Up" : "Back");
      if (this.currentRoom()) add("s", this.current()?.kind === "sandboxes" ? "List" : "Conversation", 45);
    } else {
      add("↑↓", "Scroll");
      if (this.hasSiblings()) add("[ ]", "Cycle", 45);
      if (this.roomWorkers().length && !this.opened && !this.files) add("tab", "Workers", 80);
      if (this.currentRoom() && !this.files) add("s", "Sandbox", 35);
      if (this.currentRoom() && !this.files) add("d", "Changes", 40);
      if (this.showsConversation()) add("a", "Activity", 60);
      if (this.showsConversation() && this.queuedCount() > 0)
        add("e", this.queueExpanded ? "Collapse queue" : "Expand queue", 55);
      const change = this.selectedChange();
      if (change) add("e", this.files?.full ? "Collapse" : "Expand", 55);
      if (this.files?.changes !== undefined) add("d", "Files");
      if (this.files) add("ctrl+r", "Refresh", 70);
      add("←", this.files?.changes !== undefined ? "Changes" : this.files ? "Files" : this.opened ? "Manager" : "Back");
    }
    if (this.previous) add("-", "Prev", 100);
    add("/", "Jump", 90);
    add("?", "Help", 10);
    add("q", "Quit", null);
    let shown = hints;
    const line = () => shown.map((hint) => hint.text).join(theme.dim(" · "));
    while (visibleWidth(line()) > Math.max(0, width - 1)) {
      let drop = -1;
      shown.forEach((hint, index) => {
        if (hint.drop === null) return;
        if (drop < 0 || hint.drop > (shown[drop]?.drop ?? -1)) drop = index;
      });
      if (drop < 0) break;
      shown = [...shown.slice(0, drop), ...shown.slice(drop + 1)];
    }
    return line();
  }

  // ── help ───────────────────────────────────────────────────────────────────

  /** Help lines wrapped to `width`, spaced when they fit, and the visible row window. */
  private helpView(width: number): { lines: string[]; rows: number; max: number } {
    const inner = Math.max(0, width - 4);
    const rows = Math.max(1, this.tui.terminal.rows - 3);
    const spaced = helpLines(true, inner);
    const lines = spaced.length <= rows ? spaced : helpLines(false, inner);
    return { lines, rows, max: Math.max(0, lines.length - rows) };
  }

  private helpPage(): number {
    return Math.max(1, this.tui.terminal.rows - 4);
  }

  private scrollHelp(step: number): void {
    const width = Math.max(1, this.tui.terminal.columns);
    const { max } = this.helpView(width);
    this.helpScroll = Math.max(0, Math.min(this.helpScroll + step, max));
    this.tui.requestRender();
  }

  /** `?`: every key, wrapped to the terminal and scrollable when it does not all fit. */
  private renderHelp(board: BoardView, width: number): string[] {
    const { lines, rows, max } = this.helpView(width);
    const top = Math.max(0, Math.min(this.helpScroll, max));
    this.helpScroll = top;
    const title = `${theme.strong(`${board.name.charAt(0).toUpperCase()}${board.name.slice(1)}`)} ${theme.dim("·")} ${theme.muted("Help")}`;
    const column: Column = { width: 0, render: () => lines.slice(top, top + rows) };
    const frame = renderFrame([column], width, this.tui.terminal.rows - 1, { title });
    const scroll = `${theme.muted("↑↓")} ${theme.dim("Scroll")} ${theme.dim("·")} `;
    const close = `${theme.muted("? / esc")} ${theme.dim("Close")} ${theme.dim("·")} `;
    const shortClose = `${theme.muted("?")} ${theme.dim("Close")} ${theme.dim("·")} `;
    const quit = `${theme.muted("q")} ${theme.dim("Quit")}`;
    const candidates = [
      ...(max > 0 ? [` ${scroll}${close}${quit}`] : []),
      ` ${close}${quit}`,
      ` ${shortClose}${quit}`,
      ` ${quit}`,
    ];
    const footer = candidates.find((line) => visibleWidth(line) <= width) ?? ` ${quit}`;
    return [...frame, footer].map((line) => truncateToWidth(line, width, ""));
  }

  // ── jump prompt ────────────────────────────────────────────────────────────

  /**
   * The prompt line in place of the key hints while `/` is open: an example of each kind of target until something is
   * typed, then why Enter didn't jump when it doesn't match.
   */
  private promptLine(width: number): string {
    const query = this.prompt ?? "";
    const shown = query ? theme.text(query) : theme.dim("14 room · t-6 task · architecture/board page · engineer");
    const left = ` ${theme.strong("/")} ${shown}${theme.muted("▌")}`;
    const missed = this.missed && query === this.missed ? `${theme.dim("No match")}  ` : "";
    const right = `${missed}${theme.muted("enter")} ${theme.dim("Jump")} ${theme.dim("·")} ${theme.muted("esc")} ${theme.dim("Cancel")}`;
    return spread(left, right, width);
  }

  /** While the prompt is open it swallows every key: typing edits, Enter jumps and Esc cancels. */
  private promptInput(data: string, is: (...keys: KeyId[]) => boolean): void {
    if (this.prompt === undefined) return;
    if (is("escape")) {
      this.prompt = undefined;
      this.tui.requestRender();
      return;
    }
    if (is("enter")) {
      const query = this.prompt.trim();
      if (!query) return;
      const before = this.capture();
      if (!this.jumpTo(query)) {
        this.missed = query;
        this.tui.requestRender();
        return;
      }
      this.prompt = undefined;
      this.record(before);
      this.sidebarViewport.follow();
      this.listViewport.follow();
      this.followSelected();
      this.syncObservation();
      this.tui.requestRender();
      return;
    }
    if (is("backspace")) {
      this.prompt = [...this.prompt].slice(0, -1).join("");
      this.tui.requestRender();
      return;
    }
    const text = printableText(data);
    if (text) {
      this.prompt += text;
      this.tui.requestRender();
    }
  }

  /** Resolves a room number, task id, page path or worker name; false when nothing matches. */
  private jumpTo(query: string): boolean {
    const board = this.board;
    if (!board) return false;
    const room = query.match(/^#?(\d+)$/);
    if (room) {
      const found = board.rooms.find((entry) => entry.id === Number(room[1]));
      if (found) return this.jumpRoom(found);
    }
    const task = board.tasks.find((entry) => entry.id === query);
    if (task) return this.jumpTask(task);
    // A page by its path, or by its own name when only one page has it.
    const named = board.pages.filter((entry) => entry.path.split("/").at(-1) === query);
    const page = board.pages.find((entry) => entry.path === query) ?? (named.length === 1 ? named[0] : undefined);
    if (page) return this.jumpPage(page.path);
    if (board.workers.includes(query)) return this.jumpWorker(query);
    return false;
  }

  /** Jumps to a room's conversation: its sidebar entry when open, else its row in Rooms. */
  private jumpRoom(room: RoomView): boolean {
    const board = this.board;
    if (!board) return false;
    this.observed = room.id;
    const all = sections(board);
    const open = all.findIndex((section) => section.kind === "room" && section.room.id === room.id);
    if (open >= 0) {
      this.changeSection(open);
      this.focus = "detail";
      this.resetDetail();
      return true;
    }
    const rooms = all.findIndex((section) => section.kind === "rooms");
    if (rooms < 0) return false;
    this.changeSection(rooms);
    const at = this.allRooms().findIndex((entry) => entry.id === room.id);
    this.item = Math.max(at, 0);
    this.focus = "detail";
    this.resetDetail();
    return true;
  }

  /** Jumps to a task's status and selects it. */
  private jumpTask(task: Task): boolean {
    const board = this.board;
    if (!board) return false;
    const status = sections(board).findIndex(
      (section) => section.kind === "status" && section.status.name === task.status,
    );
    if (status < 0) return false;
    this.changeSection(status);
    const tasks = board.tasks.filter((entry) => entry.status === task.status);
    const at = tasks.findIndex((entry) => entry.id === task.id);
    this.item = Math.max(at, 0);
    this.focus = "detail";
    this.constrainFocus();
    return true;
  }

  /** Jumps to a page path, rebuilding the nested level stack the list is inside. */
  private jumpPage(path: string): boolean {
    const board = this.board;
    if (!board) return false;
    const segments = path.split("/");
    const top = segments[0] ?? path;
    const index = sections(board).findIndex((section) => section.kind === "page" && section.path === top);
    if (index < 0) return false;
    this.changeSection(index);
    for (let depth = 2; depth < segments.length; depth++) {
      const parent = segments.slice(0, depth - 1).join("/");
      const entered = segments.slice(0, depth).join("/");
      const nodes = pagesUnder(board.pages, parent);
      const at = nodes.findIndex((node) => node.path === entered);
      if (at >= 0) this.inside.push({ path: entered, item: at });
    }
    if (segments.length > 1) {
      const nodes = this.pageNodes();
      const at = nodes.findIndex((node) => node.path === path);
      this.item = Math.max(at, 0);
    }
    this.focus = "detail";
    this.listViewport.follow();
    this.resetDetail();
    // A top-level page has no row of its own in its section's list: keep it shown while its children list sits below.
    this.pageJump = path === this.insidePath() ? path : undefined;
    return true;
  }

  /** Jumps to a worker's sessions list. */
  private jumpWorker(name: string): boolean {
    const board = this.board;
    if (!board) return false;
    const index = sections(board).findIndex((section) => section.kind === "worker" && section.name === name);
    if (index < 0) return false;
    this.changeSection(index);
    this.focus = "list";
    this.constrainFocus();
    return true;
  }

  // ── history ────────────────────────────────────────────────────────────────

  /** Where the screen is now, with the identities needed to return to it later. */
  private capture(): Place {
    const section = this.current();
    const board = this.board;
    let itemKey: string | undefined;
    if (board && section) {
      switch (section.kind) {
        case "status":
          itemKey = board.tasks.filter((task) => task.status === section.status.name)[this.item]?.id;
          break;
        case "rooms": {
          const room = this.allRooms()[this.item];
          if (room) itemKey = String(room.id);
          break;
        }
        case "sandboxes": {
          const room = sandboxRooms(board)[this.item];
          if (room) itemKey = String(room.id);
          break;
        }
        case "worker": {
          const found = workerSessions(board, section.name)[this.item];
          if (found) itemKey = `${found.room.id}:${found.session.key}`;
          break;
        }
        case "page":
          itemKey = this.selectedPage()?.path ?? this.pageNodes()[this.item]?.path;
          break;
        case "room":
          break;
      }
    }
    const selectedWorker = this.roomWorkers()[this.worker]?.key;
    return {
      section: section ? sectionRef(section) : { kind: "rooms" },
      focus: this.focus,
      item: this.item,
      ...(itemKey !== undefined && { itemKey }),
      inside: this.inside.map((entry) => ({ ...entry })),
      worker: this.worker,
      ...(typeof selectedWorker === "number" && { workerKey: selectedWorker }),
      ...(this.opened !== undefined && { opened: this.opened }),
      ...(this.files && { files: copyFiles(this.files) }),
      ...(this.pageJump !== undefined && { pageJump: this.pageJump }),
      scroll: { ...this.scroll },
    };
  }

  /** Remembers `before` when a key moved to another place, not when it only scrolled or expanded. */
  private record(before: Place): void {
    if (placeShape(before) !== placeShape(this.capture())) this.previous = before;
  }

  /** `-`: back to the exact place before, and again to where you were. */
  private togglePrevious(): void {
    const target = this.previous;
    if (!target) return;
    const current = this.capture();
    this.apply(target);
    this.previous = current;
    this.observed = this.rightRoom()?.id;
    this.syncObservation();
    this.tui.requestRender();
  }

  /** Puts the screen back at `place`, resolving its section and selections by identity. */
  private apply(place: Place): void {
    const board = this.board;
    if (!board) return;
    const all = sections(board);
    let index = all.findIndex((section) => sameSection(section, place.section));
    if (index < 0) index = this.fallbackSection(all, place.section);
    this.section = index;
    const section = all[index];
    if (!section) return;
    this.inside = section.kind === "page" ? place.inside.map((entry) => ({ ...entry })) : [];
    this.inside.forEach((entry, at) => {
      const parent = at === 0 ? (section.kind === "page" ? section.path : undefined) : this.inside[at - 1]?.path;
      if (!parent) return;
      const found = pagesUnder(board.pages, parent).findIndex((node) => node.path === entry.path);
      if (found >= 0) entry.item = found;
    });
    while (this.inside.length && !this.pageNodes().length) this.inside.pop();
    this.item = section ? this.resolveItem(section, place) : 0;
    this.pageJump =
      section.kind === "page" && place.pageJump && board.pages.some((page) => page.path === place.pageJump)
        ? place.pageJump
        : undefined;
    const workers = this.roomWorkers();
    const workerIndex =
      place.workerKey !== undefined ? workers.findIndex((session) => session.key === place.workerKey) : -1;
    this.worker = clamp(workerIndex >= 0 ? workerIndex : place.worker, workers.length);
    this.opened = place.opened;
    this.files = copyFiles(place.files);
    this.focus = place.focus;
    this.scroll = { ...place.scroll };
    this.constrainFocus();
    this.sidebarViewport.follow();
    this.listViewport.follow();
    this.workersViewport.follow();
    this.filesViewport.follow();
    this.followSelected();
  }

  /** Where a missing history section lands instead of a stale index. */
  private fallbackSection(all: Section[], ref: SectionRef): number {
    const find = (kind: Section["kind"]) => all.findIndex((section) => section.kind === kind);
    switch (ref.kind) {
      case "room":
        return Math.max(0, find("rooms"));
      case "status":
        return Math.max(0, find("status"));
      case "page":
        return Math.max(0, find("page"));
      case "worker":
        return Math.max(0, find("worker"));
      case "rooms":
        return Math.max(0, find("rooms"));
      case "sandboxes":
        return Math.max(0, find("sandboxes"));
    }
  }

  /** The row index matching the place's stable identity, falling back to its old index. */
  private resolveItem(section: Section, place: Place): number {
    const board = this.board;
    if (!board) return 0;
    switch (section.kind) {
      case "status": {
        const tasks = board.tasks.filter((task) => task.status === section.status.name);
        const found = place.itemKey ? tasks.findIndex((task) => task.id === place.itemKey) : -1;
        return clamp(found >= 0 ? found : place.item, tasks.length);
      }
      case "rooms": {
        const rooms = this.allRooms();
        const found = place.itemKey ? rooms.findIndex((room) => String(room.id) === place.itemKey) : -1;
        return clamp(found >= 0 ? found : place.item, rooms.length);
      }
      case "sandboxes": {
        const rooms = sandboxRooms(board);
        const found = place.itemKey ? rooms.findIndex((room) => String(room.id) === place.itemKey) : -1;
        return clamp(found >= 0 ? found : place.item, rooms.length);
      }
      case "worker": {
        const sessions = workerSessions(board, section.name);
        const found = place.itemKey
          ? sessions.findIndex(({ room, session }) => `${room.id}:${session.key}` === place.itemKey)
          : -1;
        return clamp(found >= 0 ? found : place.item, sessions.length);
      }
      case "page": {
        const nodes = this.pageNodes();
        const found = place.itemKey ? nodes.findIndex((node) => node.path === place.itemKey) : -1;
        return clamp(found >= 0 ? found : place.item, nodes.length);
      }
      case "room":
        return 0;
    }
  }

  /** Keeps focus on a pane the restored place actually has. */
  private constrainFocus(): void {
    const section = this.current();
    if (!section) return;
    if (this.files?.changes !== undefined) {
      // Reconcile a restored selection with the snapshot, or keep its focus until one arrives.
      this.syncChangesState();
      return;
    }
    if (this.focus === "sidebar") return;
    if (this.focus === "files" && !this.files) this.focus = section.kind === "room" ? "detail" : "list";
    else if (this.focus === "workers" && !this.roomWorkers().length)
      this.focus = section.kind === "room" ? "detail" : "list";
    else if (this.focus === "list" && section.kind === "room") this.focus = "detail";
    else if (this.focus === "detail" && !this.hasDetail()) this.focus = "list";
  }

  // ── navigation ─────────────────────────────────────────────────────────────

  /** `[` and `]`: the previous or next sibling of the detail on screen. */
  private sibling(step: number): void {
    if (this.focus !== "detail" || !this.board) return;
    const section = this.current();
    if (!section) return;
    if (this.files?.changes !== undefined) {
      const count = this.currentDiff()?.files.length ?? 0;
      if (count <= 1) return;
      this.selectChange(wrapped((this.files.changes ?? 0) + step, count));
      this.scroll = scrollTop();
      return;
    }
    if (this.files) return;
    if (this.opened !== undefined) {
      const sessions = this.roomWorkers();
      if (sessions.length <= 1) return;
      this.worker = wrapped(this.worker + step, sessions.length);
      this.opened = sessions[this.worker]?.key as number | undefined;
      this.resetDetail();
      return;
    }
    if (section.kind === "room") {
      this.cycleRoomSection(step);
      return;
    }
    if (section.kind === "sandboxes" || this.pageJump) return;
    const count = this.items().length;
    if (count <= 1) return;
    this.item = wrapped(this.item + step, count);
    this.worker = 0;
    this.opened = undefined;
    this.listViewport.follow();
    this.resetDetail();
  }

  /** Moves to the next open room's sidebar entry, for sibling navigation or `r`. */
  private cycleRoomSection(step: number): void {
    const board = this.board;
    const section = this.current();
    if (!board || !section) return;
    const all = sections(board);
    const open = all.flatMap((entry, index) => (entry.kind === "room" ? [index] : []));
    if (!open.length) {
      const rooms = all.findIndex((entry) => entry.kind === "rooms");
      if (rooms >= 0 && section.kind !== "rooms") this.changeSection(rooms);
      return;
    }
    const here = section.kind === "room" ? open.indexOf(this.section) : -1;
    const next = here >= 0 ? open[wrapped(here + step, open.length)] : open[step < 0 ? open.length - 1 : 0];
    if (next === undefined) return;
    if (next === this.section) {
      if (section.kind === "room") this.observed = section.room.id;
      return;
    }
    this.changeSection(next);
    const changed = this.current();
    if (changed?.kind === "room") this.observed = changed.room.id;
  }

  /** Selects a sidebar entry afresh, leaving its lists and sandbox at the start. */
  private changeSection(index: number): void {
    this.section = index;
    this.item = 0;
    this.worker = 0;
    this.opened = undefined;
    this.files = undefined;
    this.inside = [];
    this.sidebarViewport.follow();
    this.listViewport.follow();
    this.resetDetail();
  }

  /** `r`: the Rooms list at first, then the next open room's sidebar entry each time it is pressed. */
  private shortcutRooms(): void {
    const board = this.board;
    const section = this.current();
    if (!board || !section) return;
    if (section.kind !== "rooms" && section.kind !== "room") {
      const rooms = sections(board).findIndex((entry) => entry.kind === "rooms");
      if (rooms >= 0) {
        this.changeSection(rooms);
        this.focus = this.focus === "sidebar" ? "sidebar" : "list";
        this.constrainFocus();
        return;
      }
    }
    this.cycleRoomSection(1);
    this.constrainFocus();
  }

  /** `t`: the first status with tasks, then each status in turn. */
  private shortcutTasks(): void {
    const board = this.board;
    if (!board) return;
    const statuses = sections(board).flatMap((section, index) =>
      section.kind === "status" ? [{ index, name: section.status.name }] : [],
    );
    if (!statuses.length) return;
    const here = statuses.findIndex(({ index }) => index === this.section);
    const next =
      this.cyclingTasks && here >= 0
        ? statuses[wrapped(here + 1, statuses.length)]
        : (statuses.find(({ name }) => board.tasks.some((task) => task.status === name)) ?? statuses[0]);
    if (next && next.index !== this.section) this.changeSection(next.index);
    this.cyclingTasks = true;
    this.constrainFocus();
  }

  /** `p`: each top-level page in turn. */
  private shortcutPages(): void {
    const board = this.board;
    if (!board) return;
    const pages = sections(board).flatMap((section, index) => (section.kind === "page" ? [index] : []));
    if (!pages.length) return;
    const here = pages.indexOf(this.section);
    const next = pages[here >= 0 ? wrapped(here + 1, pages.length) : 0];
    if (next !== undefined && (next !== this.section || this.inside.length > 0)) this.changeSection(next);
    this.constrainFocus();
  }

  /** `w`: each worker in turn. */
  private shortcutWorkers(): void {
    const board = this.board;
    if (!board) return;
    const workers = sections(board).flatMap((section, index) => (section.kind === "worker" ? [index] : []));
    if (!workers.length) return;
    const here = workers.indexOf(this.section);
    const next = workers[here >= 0 ? wrapped(here + 1, workers.length) : 0];
    if (next !== undefined && next !== this.section) this.changeSection(next);
    if (this.focus !== "sidebar") this.focus = "list";
    this.constrainFocus();
  }

  /** `s`: the current room's sandbox from anywhere, toggling back if it is already open; else Sandboxes. */
  private shortcutSandbox(): void {
    const board = this.board;
    if (!board) return;
    const room = this.currentRoom();
    if (!room) {
      this.observed = undefined;
      const sandboxes = sections(board).findIndex((section) => section.kind === "sandboxes");
      if (sandboxes >= 0 && sandboxes !== this.section) this.changeSection(sandboxes);
      this.constrainFocus();
      return;
    }
    this.observed = room.id;
    if (this.files?.room === room.id) {
      this.toggleFiles();
      return;
    }
    const returnFocus = this.focus;
    this.showRoomInSection(room);
    this.opened = undefined;
    this.files = { room: room.id, dir: "", item: 0, up: [], returnFocus };
    this.focus = "files";
    this.filesViewport.follow();
    this.resetDetail();
  }

  /** `d`: the current room's changed files from anywhere, toggling back to its files when already open. */
  private shortcutChanges(): void {
    const room = this.currentRoom();
    if (!room) return;
    this.observed = room.id;
    if (this.files?.room === room.id) {
      this.toggleChanges();
      return;
    }
    const returnFocus = this.focus;
    this.showRoomInSection(room);
    this.opened = undefined;
    this.files = { room: room.id, dir: "", item: 0, up: [], returnFocus };
    this.toggleChanges();
  }

  /** Makes `room` the room on screen, choosing its sidebar entry or its row in Rooms. */
  private showRoomInSection(room: RoomView): void {
    const board = this.board;
    const section = this.current();
    if (!board || !section) return;
    if (
      (section.kind === "room" && section.room.id === room.id) ||
      (section.kind === "rooms" && this.shownRoom()?.id === room.id) ||
      (section.kind === "sandboxes" && this.sandboxRoom()?.id === room.id)
    )
      return;
    const all = sections(board);
    const open = all.findIndex((entry) => entry.kind === "room" && entry.room.id === room.id);
    if (open >= 0) {
      this.changeSection(open);
      return;
    }
    const rooms = all.findIndex((entry) => entry.kind === "rooms");
    if (rooms < 0) return;
    this.changeSection(rooms);
    const at = this.allRooms().findIndex((entry) => entry.id === room.id);
    this.item = Math.max(at, 0);
    this.resetDetail();
  }

  /** The current room: pinned while its sandbox is open, else shown or selected in Rooms or Sandboxes, or a session's. */
  private currentRoom(): RoomView | undefined {
    if (this.files) return this.sandboxRoom();
    const section = this.current();
    if (!section) return undefined;
    switch (section.kind) {
      case "room":
        return section.room;
      case "rooms":
        return this.shownRoom();
      case "sandboxes":
        return this.sandboxRoom();
      case "worker":
        return this.workerSession()?.room;
      default:
        return undefined;
    }
  }

  /** Whether `[` and `]` have a sibling detail to move to. */
  private hasSiblings(): boolean {
    if (this.focus !== "detail") return false;
    const section = this.current();
    if (!section) return false;
    if (this.files?.changes !== undefined) return (this.currentDiff()?.files.length ?? 0) > 1;
    if (this.files) return false;
    if (this.opened !== undefined) return this.roomWorkers().length > 1;
    if (section.kind === "room") {
      const board = this.board;
      return board ? sections(board).filter((entry) => entry.kind === "room").length > 1 : false;
    }
    if (section.kind === "sandboxes" || this.pageJump) return false;
    return this.items().length > 1;
  }

  private focusedList(): ListViewport | undefined {
    switch (this.focus) {
      case "sidebar":
        return this.sidebarViewport;
      case "list":
        return this.listViewport;
      case "workers":
        return this.workersViewport;
      case "files":
        return this.filesViewport;
      case "detail":
        return undefined;
    }
  }

  private move(step: number): void {
    this.focusedList()?.follow();
    if (this.focus === "detail") scrollBy(this.scroll, step);
    else if (this.focus === "workers") this.worker = clamp(this.worker + step, this.roomWorkers().length);
    else if (this.focus === "files" && this.files?.changes !== undefined) {
      this.selectChange((this.files.changes ?? 0) + step);
      this.scroll = scrollTop();
    } else if (this.focus === "files" && this.files)
      this.files.item = clamp(this.files.item + step, this.fileRows().length);
    else if (this.focus === "sidebar" && this.board) {
      const section = clamp(this.section + step, sections(this.board).length);
      if (section !== this.section) this.observed = undefined;
      this.section = section;
      this.item = 0;
      this.worker = 0;
      this.opened = undefined;
      this.files = undefined;
      this.inside = [];
      this.listViewport.follow();
      this.resetDetail();
      this.followSelected();
    } else {
      this.item = clamp(this.item + step, this.items().length);
      this.worker = 0;
      this.opened = undefined;
      this.files = undefined;
      this.resetDetail();
    }
  }

  /**
   * `→`: from the sidebar to the list; from a row to what it opens. A page with pages under it goes down a level;
   * anything else focuses the detail, to scroll.
   */
  private forward(): void {
    // A room has no list: → goes straight to its conversation.
    if (this.focus === "sidebar" && this.files) this.focus = this.files.open ? "detail" : "files";
    else if (this.focus === "sidebar") {
      const current = this.current();
      const room = current?.kind === "room";
      if (room) this.observed = current.room.id;
      if (!room && current?.kind === "page" && this.pageJump) this.resetDetail();
      this.focus = room || this.sidebarShowsRoom(this.shownRoom()) ? "detail" : "list";
    } else if (this.focus === "files" && this.files?.changes !== undefined) {
      if (this.selectedChange()) this.focus = "detail";
    } else if (this.focus === "files") this.openFile();
    else if (this.focus === "workers") {
      this.opened = this.roomWorkers()[this.worker]?.key as number | undefined;
      const room = this.shownRoom();
      if (room) this.observed = room.id;
      this.focus = "detail";
      this.resetDetail();
    } else if (this.focus !== "list") return;
    else if (this.current()?.kind === "sandboxes") {
      if (this.sandboxRoom()) this.toggleFiles();
    } else if (this.pageNodes()[this.item]?.below) {
      this.inside.push({ path: this.pageNodes()[this.item]?.path ?? "", item: this.item });
      this.item = 0;
      this.listViewport.follow();
      this.resetDetail();
    } else if (this.hasDetail()) {
      if (this.current()?.kind === "page" && this.pageJump) this.resetDetail();
      this.focus = "detail";
      const section = this.current();
      if (section?.kind === "rooms") {
        const room = this.allRooms()[this.item];
        if (room) this.observed = room.id;
      } else if (section?.kind === "worker") {
        const found = this.workerSession();
        if (found) this.observed = found.room.id;
      }
    }
  }

  /** `←`: from a session to its room's Workers list, from that list to the conversation, up a level of pages, else back a column. */
  private back(): void {
    if (this.focus === "sidebar") return;
    if (this.files) this.closeFile();
    else if (this.opened && this.focus === "detail") {
      this.closeSession();
      this.focus = "workers";
    } else if (this.focus === "workers") this.focus = "detail";
    else if (this.focus === "detail") {
      if (this.current()?.kind === "page" && this.pageJump) this.resetDetail();
      this.focus = this.current()?.kind === "room" ? "sidebar" : "list";
    } else if (this.focus === "list" && this.inside.length) {
      this.item = this.inside.pop()?.item ?? 0;
      this.listViewport.follow();
      this.resetDetail();
    } else this.focus = "sidebar";
  }

  /** The panes on screen, left to right: what Tab and Shift+Tab cycle. */
  private focusOrder(): Focus[] {
    const section = this.current();
    if (!section) return ["sidebar"];
    // The sandbox stands in for the conversation and its Workers list.
    if (this.files) {
      if (this.files.open) return ["sidebar", "detail"];
      const changed = this.selectedChange();
      return this.files.changes !== undefined && changed ? ["sidebar", "files", "detail"] : ["sidebar", "files"];
    }
    const order: Focus[] = section.kind === "room" ? ["sidebar"] : ["sidebar", "list"];
    if (this.hasDetail()) order.push("detail");
    if (this.roomWorkers().length) order.push("workers");
    return order;
  }

  /** Tab moves to the next pane; Shift+Tab to the one before, round the columns. */
  private cycleFocus(step: number): void {
    const order = this.focusOrder();
    const at = order.indexOf(this.focus);
    const next = at >= 0 ? wrapped(at + step, order.length) : step > 0 ? 0 : order.length - 1;
    const focus = order[next] ?? "sidebar";
    // A page picked by path has no page row selected; entering its list selects the first child instead.
    if (focus === "list" && this.current()?.kind === "page" && this.pageJump) this.resetDetail();
    this.focus = focus;
    // The Workers list belongs to the manager's conversation: reaching it leaves an open session.
    if (this.focus === "workers" && this.opened) this.closeSession();
  }

  /** Whether the right shows a manager's or session's conversation, open for scrolling. */
  private showsConversation(): boolean {
    return this.focus === "detail" && Boolean(this.shownRoom() || this.workerSession()) && !this.files;
  }

  /** The session selected under a worker. */
  private workerSession(): WorkerSession | undefined {
    const section = this.current();
    return section?.kind === "worker" && this.board ? workerSessions(this.board, section.name)[this.item] : undefined;
  }

  /** The room on the right, pinned to an open sandbox's room, else the room section's or the one selected under Rooms. */
  private shownRoom(): RoomView | undefined {
    if (this.files) return this.board?.rooms.find((room) => room.id === this.files?.room);
    const section = this.current();
    if (section?.kind === "room") return section.room;
    return section?.kind === "rooms" ? this.allRooms()[this.item] : undefined;
  }

  /** The room whose sandbox is shown: an open sandbox stays on its room, else the shown or selected sandbox room. */
  private sandboxRoom(): RoomView | undefined {
    const board = this.board;
    if (!board) return undefined;
    if (this.files) return board.rooms.find((room) => room.id === this.files?.room);
    if (this.current()?.kind !== "sandboxes") return this.shownRoom();
    return sandboxRooms(board)[this.item];
  }

  /** The sessions in the shown room's Workers list. */
  private roomWorkers(): SessionView[] {
    const room = this.shownRoom();
    return room ? this.people(room) : [];
  }

  /** Back from a session to its room's manager. */
  private closeSession(): void {
    this.opened = undefined;
    this.resetDetail();
  }

  /** `s`: the current room's sandbox in place of its conversation, and back; under Sandboxes, back to the list. */
  private toggleFiles(): void {
    const returnFocus = this.files?.returnFocus;
    this.opened = undefined;
    const room = this.sandboxRoom();
    this.files = this.files || !room ? undefined : { room: room.id, dir: "", item: 0, up: [], returnFocus: this.focus };
    if (this.files) this.observed = this.files.room;
    this.filesViewport.follow();
    this.focus = this.files ? "files" : (returnFocus ?? (this.current()?.kind === "sandboxes" ? "list" : "detail"));
    this.resetDetail();
    this.constrainFocus();
  }

  /** The live state's diff for the selected room, when its changes stream has delivered a snapshot. */
  private currentDiff(room = this.sandboxRoom()?.id): Diff | undefined {
    return this.changesState(room)?.diff;
  }

  /** The selected room's live changes state, if the connection is currently following it. */
  private changesState(room?: number): ChangesState | undefined {
    const follow = this.connection.changesFollow();
    return room !== undefined && follow?.room === room ? follow.value : undefined;
  }

  /** The summary the room header and Changes list share: the live snapshot, else the last successful count. */
  private changesSummaryFor(room: RoomView): ChangesSummary | undefined {
    const live = this.changesState(room.id);
    if (live) return summarizeChanges(live.diff);
    return this.lastChanges.get(room.id);
  }

  /** The selected changed file, by path, when it is still in the current summary. */
  private selectedChange() {
    const files = this.files;
    if (!files || files.changes === undefined || files.changePath === undefined) return undefined;
    return this.currentDiff(files.room)?.files.find((file) => file.path === files.changePath);
  }

  /** Selects a changed file by index in the latest summary and remembers its identity. */
  private selectChange(index: number): void {
    const files = this.files;
    if (!files) return;
    const diff = this.currentDiff(files.room);
    const count = diff?.files.length ?? 0;
    files.changes = count ? clamp(index, count) : 0;
    files.changePath = count ? diff?.files[files.changes]?.path : undefined;
  }

  /** `e`: show or hide unchanged lines in the selected diff, or expand or collapse a conversation's queue. */
  private toggleExpand(): void {
    if (this.toggleFullDiff()) return;
    if (this.showsConversation() && this.queuedCount() > 0) this.queueExpanded = !this.queueExpanded;
  }

  /** `e` on a selected changed file: show or hide unchanged lines in its diff. */
  private toggleFullDiff(): boolean {
    const files = this.files;
    if (!files || !this.selectedChange()) return false;
    files.full = !files.full;
    return true;
  }

  /** How many inputs the followed conversation has queued now. */
  private queuedCount(): number {
    return (this.live()?.value as Transcript | undefined)?.queued?.length ?? 0;
  }

  /** The entries of the open sandbox folder. */
  private fileRows() {
    return this.files ? folderEntries(this.live()?.value as SandboxPath | undefined) : [];
  }

  /** `d`: the sandbox's changes, each beside its diff, in place of its files, and back. */
  private toggleChanges(): void {
    const files = this.files;
    if (!files) return;
    files.open = undefined;
    if (files.changes === undefined) {
      const diff = this.currentDiff(files.room);
      const at = files.changePath && diff ? diff.files.findIndex((file) => file.path === files.changePath) : -1;
      if (at >= 0) files.changes = at;
      else {
        files.changes = 0;
        if (diff) files.changePath = diff.files[0]?.path;
      }
    } else {
      files.changes = undefined;
    }
    this.filesViewport.follow();
    this.focus = "files";
    this.scroll = scrollTop();
  }

  /** `→` on a sandbox row: a folder goes in, a file opens its text. */
  private openFile(): void {
    const files = this.files;
    const row = this.fileRows()[files?.item ?? 0];
    if (!files || !row) return;
    const path = (name: string) => (files.dir ? `${files.dir}/${name}` : name);
    if (row.kind === "file") files.open = path(row.name);
    else {
      files.up.push({ dir: files.dir, item: files.item });
      files.dir = path(row.name);
      files.item = 0;
      this.filesViewport.follow();
      return;
    }
    this.focus = "detail";
    this.scroll = scrollTop();
  }

  /**
   * `←` in the sandbox: from a diff to the changes, from the changes to the files, closes a file, goes up a folder,
   * else back to the conversation.
   */
  private closeFile(): void {
    const files = this.files;
    if (!files) return;
    if (files.changes !== undefined) {
      if (this.focus === "files") this.toggleChanges();
    } else if (files.open) files.open = undefined;
    else if (files.up.length) Object.assign(files, files.up.pop());
    else {
      this.toggleFiles();
      return;
    }
    this.focus = "files";
    this.filesViewport.follow();
  }

  /** The sessions of the workers a room's manager runs. */
  private people(room: RoomView): SessionView[] {
    return room.sessions.filter((session) => session.key !== "manager");
  }

  /** Whether the right has something to focus: a room, session, task, page or sandbox is selected. */
  private hasDetail(): boolean {
    return Boolean(this.selectedTask() || this.detail());
  }

  /**
   * A new selection starts at the top, or at the newest line for transcripts and rooms, which follow it until
   * scrolled up.
   */
  private resetDetail(): void {
    this.pageJump = undefined;
    this.queueExpanded = false;
    this.workersViewport.follow();
    const kind = this.current()?.kind;
    this.scroll = !this.files && (kind === "room" || kind === "rooms" || kind === "worker") ? scrollEnd() : scrollTop();
  }

  // ── selection ──────────────────────────────────────────────────────────────

  private current(): Section | undefined {
    return this.board && sections(this.board)[this.section];
  }

  private items(): unknown[] {
    const section = this.current();
    if (!this.board || !section) return [];
    switch (section.kind) {
      case "status":
        return this.board.tasks.filter((task) => task.status === section.status.name);
      case "rooms":
        return this.allRooms();
      case "room":
        return [];
      case "sandboxes":
        return sandboxRooms(this.board);
      case "worker":
        return workerSessions(this.board, section.name);
      case "page":
        return this.pageNodes();
    }
  }

  private selectedTask() {
    const section = this.current();
    return this.board && section?.kind === "status"
      ? this.board.tasks.filter((task) => task.status === section.status.name)[this.item]
      : undefined;
  }

  /** In a page section, the path the list is inside: the top-level one at first, then the ones `→` went into. */
  private insidePath(): string | undefined {
    const section = this.current();
    return section?.kind === "page" ? (this.inside.at(-1)?.path ?? section.path) : undefined;
  }

  /** The pages one level under the one the list is inside. */
  private pageNodes(): PageNode[] {
    const inside = this.insidePath();
    return this.board && inside ? pagesUnder(this.board.pages, inside) : [];
  }

  /**
   * The page on the right: the selected one, as in every other section; the page the list is inside when it has
   * none under it.
   * Design: landing on a top-level page selects its first page (with `›`), like threads or sessions; showing the
   * top-level page itself with nothing selected was tried and read as broken.
   */
  private selectedPage(): PageNode | undefined {
    const inside = this.insidePath();
    if (!this.board || !inside) return undefined;
    if (this.pageJump) return pageNode(this.board.pages, this.pageJump);
    const nodes = this.pageNodes();
    return nodes.length ? nodes[this.item] : pageNode(this.board.pages, inside);
  }

  // ── live data ──────────────────────────────────────────────────────────────

  /** A new overview: keeps the selection on sections and items that still exist, and follows what it shows. */
  private show(board: BoardView): void {
    const first = !this.board;
    const currentSection = this.current();
    const previousSection = currentSection ? sectionRef(currentSection) : undefined;
    this.board = board;
    if (first) this.resetDetail();
    for (const id of [...this.lastChanges.keys()]) {
      const stored = board.rooms.find((room) => room.id === id);
      if (!stored || sandboxRemoved(stored)) this.lastChanges.delete(id);
    }
    const vanished =
      this.files && !board.rooms.some((room) => room.id === this.files?.room && !sandboxRemoved(room))
        ? this.files.room
        : undefined;
    if (vanished !== undefined) {
      // The room behind an open sandbox is gone or expired: close it rather than show a stale sandbox.
      this.files = undefined;
      if (this.focus === "files" || this.focus === "detail") this.focus = "list";
    }
    // Sections and items come and go (`board.yaml` changes on restart); keep the selection on ones that exist.
    this.section = clamp(this.section, sections(board).length);
    if (this.files) {
      if (this.pinSandbox(board)) this.sidebarViewport.follow();
    } else if (vanished !== undefined && previousSection?.kind === "room" && previousSection.room === vanished) {
      const rooms = sections(board).findIndex((section) => section.kind === "rooms");
      if (rooms >= 0) {
        const sectionBefore = this.section;
        const itemBefore = this.item;
        this.section = rooms;
        this.item = 0;
        this.inside = [];
        this.worker = 0;
        this.opened = undefined;
        if (this.section !== sectionBefore || this.item !== itemBefore) this.sidebarViewport.follow();
      }
    }
    if (this.pageJump && (this.current()?.kind !== "page" || !board.pages.some((page) => page.path === this.pageJump)))
      this.pageJump = undefined;
    // A page the list was inside may be gone: go back up to one that still has pages.
    while (this.inside.length && !this.pageNodes().length) this.item = this.inside.pop()?.item ?? 0;
    this.item = clamp(this.item, this.items().length);
    this.worker = clamp(this.worker, this.roomWorkers().length);
    // Changes gets its panes from the scoped snapshot and patch, not the main detail subscription.
    if (this.files?.changes === undefined && !this.hasDetail() && this.focus !== "sidebar") this.focus = "list";
    this.followSelected();
    this.syncObservation();
    this.tui.requestRender();
  }

  /** Keeps an open sandbox's sidebar entry and selection on its room; true when either moved. */
  private pinSandbox(board: BoardView): boolean {
    const files = this.files;
    if (!files) return false;
    const room = board.rooms.find((entry) => entry.id === files.room);
    if (!room) return false;
    const all = sections(board);
    const current = all[this.section];
    if (current?.kind === "rooms") {
      const at = this.allRooms().findIndex((entry) => entry.id === room.id);
      if (at >= 0) {
        const changed = this.item !== at;
        this.item = at;
        return changed;
      }
    }
    if (current?.kind === "sandboxes") {
      const at = sandboxRooms(board).findIndex((entry) => entry.id === room.id);
      if (at >= 0) {
        const changed = this.item !== at;
        this.item = at;
        return changed;
      }
    }
    if (current?.kind === "room" && current.room.id === room.id) return false;
    const sectionBefore = this.section;
    const itemBefore = this.item;
    const open = all.findIndex((entry) => entry.kind === "room" && entry.room.id === room.id);
    if (open >= 0) {
      this.section = open;
      this.item = 0;
      this.worker = 0;
      this.opened = undefined;
      this.inside = [];
      return this.section !== sectionBefore || this.item !== itemBefore;
    }
    const rooms = all.findIndex((entry) => entry.kind === "rooms");
    if (rooms < 0) return false;
    this.section = rooms;
    const at = this.allRooms().findIndex((entry) => entry.id === room.id);
    this.item = Math.max(at, 0);
    this.worker = 0;
    this.opened = undefined;
    this.inside = [];
    return this.section !== sectionBefore || this.item !== itemBefore;
  }

  /** A stream or overview detail changed: update the shared change state, selection and patch. */
  private detailChanged(): void {
    const followed = this.connection.current();
    if (followed?.detail.kind === "conversation" && (followed.value as Transcript | undefined)?.queued?.length === 0)
      this.queueExpanded = false;
    this.syncChangesState();
    this.syncObservation();
    this.checkPatchOutcome();
    this.tui.requestRender();
  }

  /** Records the latest successful summary and keeps the selected changed file by path on a new revision. */
  private syncChangesState(): void {
    const follow = this.connection.changesFollow();
    if (!follow?.value) return;
    this.lastChanges.set(follow.room, summarizeChanges(follow.value.diff));
    const files = this.files;
    if (!files || files.room !== follow.room || files.changes === undefined) return;
    const diff = follow.value.diff;
    const count = diff.files.length;
    const old = files.changePath;
    const oldAt = old === undefined ? -1 : diff.files.findIndex((file) => file.path === old);
    if (oldAt >= 0) {
      files.changes = oldAt;
      files.changePath = old;
      return;
    }
    if (old !== undefined && this.focus === "detail") this.focus = "files";
    if (!count && this.focus === "detail") this.focus = "files";
    files.changes = count ? clamp(files.changes ?? 0, count) : 0;
    files.changePath = count ? diff.files[files.changes]?.path : undefined;
  }

  /** Sidebar focus does not close a conversation opened from the global Rooms list. */
  private sidebarShowsRoom(room: RoomView | undefined): boolean {
    return this.focus === "sidebar" && room !== undefined && this.observed === room.id;
  }

  /** The room whose conversation, session, files or changes is actually on the right. */
  private rightRoom(): RoomView | undefined {
    const board = this.board;
    if (!board) return undefined;
    if (this.files) return board.rooms.find((room) => room.id === this.files?.room);
    const section = this.current();
    if (!section) return undefined;
    switch (section.kind) {
      case "room":
        return section.room;
      case "rooms":
        return this.focus === "detail" || this.focus === "workers" || this.sidebarShowsRoom(this.allRooms()[this.item])
          ? this.allRooms()[this.item]
          : undefined;
      case "worker":
        return this.focus === "detail" ? this.workerSession()?.room : undefined;
      default:
        return undefined;
    }
  }

  /** Whether the explicitly opened room should live-observe or take a closed one-shot snapshot. */
  private observationTarget(room: RoomView): "live" | "oneshot" | undefined {
    if (this.rightRoom()?.id !== room.id) return undefined;
    if (sandboxRemoved(room)) return undefined;
    if (room.closedAt !== undefined)
      return this.files?.room === room.id && this.files.changes !== undefined ? "oneshot" : undefined;
    return "live";
  }

  /**
   * Keeps the room-scoped changes and patch streams aligned with the explicitly opened room. Toggling among that
   * room's conversation, Files and Changes leaves the changes subscription alone; leaving the room ends it.
   */
  private syncObservation(): void {
    if (this.connection.disconnected) return;
    const right = this.rightRoom();
    if (this.observed !== undefined && right?.id !== this.observed) this.observed = undefined;
    if (this.observed === undefined) {
      this.connection.changes(undefined);
      this.observedMode = undefined;
      this.connection.patch(undefined, undefined, "");
      this.selectedPatchKey = undefined;
      this.patchRetry = undefined;
      this.lastHandledPatch = undefined;
      return;
    }
    const room = this.board?.rooms.find((entry) => entry.id === this.observed);
    const target = room && this.observationTarget(room);
    // A room closing or reopening changes how it is observed: an open room's watcher gives way to a closed room's
    // one fresh snapshot, and that finished snapshot gives way to a live watcher again when the room reopens.
    if (target && this.observedMode !== undefined && target !== this.observedMode) this.connection.changes(undefined);
    this.observedMode = target;
    if (target) this.connection.changes(this.observed);
    else this.connection.changes(undefined);
    this.syncPatch();
  }

  /** Requests only the selected file's patch, keyed to the shared live revision. */
  private syncPatch(): void {
    const files = this.files;
    const room = files?.room;
    if (!files || files.changes === undefined || room === undefined) {
      this.connection.patch(undefined, undefined, "");
      this.selectedPatchKey = undefined;
      this.patchRetry = undefined;
      this.lastHandledPatch = undefined;
      return;
    }
    const follow = this.connection.changesFollow();
    const diff = this.currentDiff(room);
    const change = this.selectedChange();
    const key = change ? `${room}:${change.path}` : undefined;
    if (key !== this.selectedPatchKey) {
      this.selectedPatchKey = key;
      this.patchRetry = undefined;
      this.lastHandledPatch = undefined;
    }
    if (!diff || !change || !follow || follow.room !== room || !follow.value) {
      this.connection.patch(undefined, undefined, "");
      return;
    }
    this.connection.patch(room, change.path, follow.value.revision);
  }

  /** Handles one patch response: a matching fresh patch resets retries; a watcherless mismatch refreshes once. */
  private checkPatchOutcome(): void {
    const patch = this.connection.patchFollow();
    if (!patch || patch.loading) return;
    const id = `${patch.room}:${patch.path}:${patch.revision}:${patch.seq}`;
    if (id === this.lastHandledPatch) return;
    this.lastHandledPatch = id;
    const files = this.files;
    const change =
      files && files.room === patch.room && files.changes !== undefined ? this.selectedChange() : undefined;
    if (!change || change.path !== patch.path || patch.error) return;
    const matches = patch.value !== undefined && sameFileChange(patch.value.change, change);
    if (matches && !patch.stale) {
      if (this.patchRetry?.key === `${patch.room}:${patch.path}`) this.patchRetry = undefined;
      return;
    }
    const changes = this.connection.changesFollow();
    const live = Boolean(changes && changes.room === patch.room && !changes.ended && !changes.error);
    if (live) return;
    const key = `${patch.room}:${patch.path}`;
    const count = this.patchRetry?.key === key ? this.patchRetry.count : 0;
    if (count >= 1) return;
    this.patchRetry = { key, count: count + 1 };
    this.connection.refreshChanges();
  }

  /** How the selected changed file's patch pane should render. */
  private changeDetailState(room: RoomView, change: FileChange): ChangeDetailState {
    const follow = this.connection.changesFollow();
    const changes = follow?.room === room.id ? follow : undefined;
    const starting = Boolean(changes?.loading && !changes.value && room.sandbox !== "running");
    const patch = this.connection.patchFollow();
    if (!patch || patch.room !== room.id || patch.path !== change.path) {
      const placeholder = starting ? "Starting sandbox…" : "Loading…";
      return { starting, placeholder };
    }
    if (patch.error) return { error: patch.error, starting };
    const key = `${room.id}:${change.path}`;
    const retries = this.patchRetry?.key === key ? this.patchRetry.count : 0;
    const live = Boolean(changes && !changes.ended && !changes.error);
    const pendingState = Boolean(changes?.loading) || live;
    const matches = patch.value !== undefined && sameFileChange(patch.value.change, change);
    const mismatched = patch.value !== undefined && !matches;
    if (retries >= 1 && !pendingState && (patch.stale || mismatched)) {
      return { starting, placeholder: "Patch is stale." };
    }
    if (matches && patch.value) {
      if (patch.loading || patch.stale || changes?.loading) {
        return { starting, file: patch.value.file, updating: true };
      }
      return { starting, file: patch.value.file };
    }
    if (patch.value !== undefined || patch.stale) return { starting, placeholder: "Updating…" };
    if (patch.loading) return { starting, placeholder: starting ? "Starting sandbox…" : "Loading…" };
    return { starting, placeholder: "Loading…" };
  }

  /** Reads the open sandbox view fresh: Files re-reads its detail, Changes forces a shared-hub revision. */
  private refreshInspection(): void {
    if (!this.files) return;
    if (this.files.changes !== undefined) {
      this.patchRetry = undefined;
      this.lastHandledPatch = undefined;
      this.connection.refreshChanges();
      return;
    }
    this.connection.refresh();
  }

  /** Whether an in-flight read is still bringing an idle sandbox up. */
  private starting(room: RoomView, followed: Followed | undefined): boolean {
    return Boolean(followed?.loading && followed.value === undefined && room.sandbox !== "running");
  }

  /** Follows the selected room, session, page or sandbox folder, and stops following the one before. */
  private followSelected(): void {
    this.connection.select(this.detail());
  }

  /** What the right follows: the shown room's manager, session or sandbox, or the selected page. */
  private detail(): Detail | undefined {
    const section = this.current();
    if (!this.board || !section) return undefined;
    switch (section.kind) {
      case "rooms":
      case "room":
      case "sandboxes": {
        const room = this.sandboxRoom();
        if (!room) return undefined;
        const { files } = this;
        if (files?.changes !== undefined) return undefined;
        if (files?.open) return { kind: "files", room: room.id, path: files.open };
        if (files) return { kind: "files", room: room.id, path: files.dir };
        if (section.kind === "sandboxes") return undefined;
        return { kind: "conversation", room: room.id, session: this.opened ?? "manager" };
      }
      case "worker": {
        const found = this.workerSession();
        return found && { kind: "conversation", room: found.room.id, session: found.session.key };
      }
      case "page": {
        const page = this.selectedPage()?.page;
        return page && { kind: "page", path: page.path };
      }
      case "status":
        return undefined;
    }
  }

  /** The followed stream, while it's still the selected one. */
  private live(): Followed | undefined {
    return this.connection.live(this.detail());
  }
}
