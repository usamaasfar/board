import { homedir } from "node:os";
import { type Component, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Client, ConversationView } from "../contract.ts";
import { type PageNode, pageNode, pagesUnder } from "../pages.ts";
import { theme } from "../theme.ts";
import type { Agent, Board, Room, SandboxPath, Session } from "../types.ts";
import { managerOf, managerSession, roomsOf, sandboxState, sessionState, sessionsOf, tasksOf } from "./data.ts";
import { type Column, renderFrame, type Scroll, scrollBy, scrollEnd, scrollTop } from "./frame.ts";
import { colorNames, SPINNER_INTERVAL_MS } from "./style.ts";
import { clamp } from "./text.ts";
import { sessionDetail, sessionList } from "./views/agents.ts";
import { pageDetail, pageList } from "./views/pages.ts";
import { roomDetail, roomList } from "./views/rooms.ts";
import { type Explorer, explorer, explorerPath, sandboxDetail, sandboxList } from "./views/sandboxes.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import type { TranscriptOptions } from "./views/transcript.ts";

/** The sidebar, the middle list, or the detail on the right. */
type Focus = "sidebar" | "list" | "detail";

/**
 * What the detail column follows live: a session's transcript, a room's manager (`manager-3`), a page's text or a
 * room's sandbox files.
 */
type Target = { kind: "session" | "page"; id: string } | { kind: "sandbox"; room: number; path: string };

interface Followed {
  target: Target;
  value?: ConversationView | string | SandboxPath;
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The whole screen, view only. Follows the board, and the selected room, session, page or sandbox folder; owns what is
 * selected and focused, and turns keys into changes of both.
 * Design: two halves. The left one is the sidebar (40%) and the list (60%); the right one, the selection in full.
 */
export class App implements Component {
  private board: Board | undefined;
  // Design: the TUI opens on the first agent's sessions with the list focused, so `↑↓` work at once.
  private focus: Focus = "list";
  private section = 0;
  private item = 0;
  /** In a page section: the pages `→` went into below the top-level one, and the row each was on, for `←`. */
  private inside: { path: string; item: number }[] = [];
  /** The detail's scrolling part. */
  private scroll: Scroll = scrollEnd();
  private files: Explorer = explorer();
  private readonly options: TranscriptOptions = { expanded: false, thinking: false };
  private followed: Followed | undefined;
  private readonly connection = new AbortController();
  private ticker?: ReturnType<typeof setInterval>;
  private disconnected = false;

  constructor(
    private readonly tui: TUI,
    private readonly client: Client,
    private readonly workspace: string,
    private readonly quit: () => void,
  ) {}

  start(): void {
    void this.followBoard();
    // Spinners turn only while something is busy.
    this.ticker = setInterval(() => {
      if (!this.disconnected && this.board?.busy.length) this.tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.ticker);
    this.connection.abort();
    this.followed?.stop.abort();
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.disconnected)
      return [truncateToWidth("Disconnected from the board server. Reconnecting… (q to quit)", width)];
    const board = this.board;
    const section = this.current();
    if (!board || !section) return [];
    // Each column's interior: the box takes 4 columns, each divider 3.
    const left = Math.floor((width - 4) / 2);
    const sidebarWidth = Math.floor(left * 0.4) - 2;
    const listWidth = left - sidebarWidth - 3;
    const sidebar = sidebarColumn(board, sections(board), this.section, this.focus === "sidebar", sidebarWidth);
    const [list, detail] = this.columns(board, section);
    const frame = renderFrame(
      [sidebar, { ...list, width: listWidth } as Column, detail as Column],
      width,
      this.tui.terminal.rows - 1,
      {
        title: `${theme.strong(board.name)} ${theme.dim("·")} ${theme.muted(board.cwd.replace(homedir(), "~"))}`,
        status: theme.dim(
          `Rooms ${board.rooms.length} · Tasks ${board.tasks.length} · Sessions ${board.sessions.length} · Running ${board.busy.length}`,
        ),
        dropFirst: this.focus !== "sidebar",
      },
    );
    return [...frame, ` ${this.keys(section)}`].map((line) => truncateToWidth(line, width, ""));
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));
    if (is("q", "ctrl+c")) {
      this.quit();
      return;
    }
    if (!this.board) return;
    const room = this.focus === "list" ? this.selectedTask()?.room : undefined;

    if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("enter") && room !== undefined) this.openRoom(room);
    else if (is("right", "l", "enter")) this.forward();
    else if (is("left", "h", "escape")) this.back();
    else if (is("tab")) this.focus = this.nextFocus();
    else if (is("e")) this.options.expanded = !this.options.expanded;
    else if (is("t")) this.options.thinking = !this.options.thinking;
    else return;
    this.followSelected();
    this.tui.requestRender();
  }

  // ── columns ────────────────────────────────────────────────────────────────

  /** The list and detail columns for the selected sidebar entry. */
  private columns(board: Board, section: Section): Column[] {
    const listFocused = this.focus === "list";
    const focused = this.focus === "detail";
    const followed = this.current() && this.live();
    const unavailable = Boolean(followed?.unavailable);
    switch (section.kind) {
      case "agent": {
        const sessions = sessionsOf(board, section.agent.name);
        const session = sessions[this.item];
        const state = (s: Session) => sessionState(board, s);
        const profile = this.focus === "sidebar" || !session;
        return [
          sessionList(sessions, state, this.item, listFocused),
          sessionDetail({
            agent: section.agent,
            sessions: { all: sessions.length, running: sessions.filter((s) => board.busy.includes(s.id)).length },
            profile,
            session,
            state: session && state(session),
            view: followed?.value as ConversationView | undefined,
            unavailable,
            options: this.options,
            // The profile reads from its top; the transcript keeps its own scroll.
            scroll: profile ? scrollTop() : this.scroll,
            focused,
          }),
        ];
      }
      case "status": {
        const tasks = tasksOf(board, section.status.name);
        const { kind } = section.status;
        return [
          taskList(tasks, kind, this.item, listFocused, section.status.name),
          taskDetail({ task: tasks[this.item], kind, scroll: this.scroll, focused }),
        ];
      }
      case "room": {
        // `# all` lists every room; a room at work lists its manager and sessions, to watch them.
        if (section.room) {
          const people = this.people(section.room);
          const person = people[this.item];
          const state = (s: Session) => sessionState(board, s);
          return [
            sessionList(people, state, this.item, listFocused),
            sessionDetail({
              agent: board.agents.find((agent) => agent.name === person?.agent) ?? (board.agents[0] as Agent),
              sessions: { all: people.length, running: people.filter((s) => board.busy.includes(s.id)).length },
              profile: !person,
              session: person,
              state: person && state(person),
              view: followed?.value as ConversationView | undefined,
              unavailable,
              options: this.options,
              scroll: this.scroll,
              focused,
            }),
          ];
        }
        const rooms = roomsOf(board);
        const room = rooms[this.item];
        const working = room
          ? this.people(room)
              .filter((s) => board.busy.includes(s.id))
              .map((s) => s.id)
          : [];
        return [
          roomList(rooms, (r) => board.sessions.filter((s) => s.room === r.id).length, this.item, listFocused),
          roomDetail(room, followed?.value as ConversationView | undefined, working, unavailable, this.scroll, focused),
        ];
      }
      case "page":
        return [
          pageList(this.pageNodes(), this.item, listFocused),
          pageDetail(this.selectedPage(), board.pages, followed?.value as string | undefined, this.scroll, focused),
        ];
      case "sandbox": {
        const sandboxes = this.sandboxes();
        const sandbox = sandboxes[this.item];
        const roomOf = (id: number) => board.rooms.find((room) => room.id === id) as Room;
        return [
          sandboxList(sandboxes, (s) => sandboxState(board, roomOf(s.room)), this.item, listFocused),
          sandboxDetail({
            sandbox,
            template: board.sandbox,
            state: sandbox && sandboxState(board, roomOf(sandbox.room)),
            shown: followed?.value as SandboxPath | undefined,
            unavailable,
            explorer: this.files,
            focused,
          }),
        ];
      }
    }
  }

  /** Only the keys that work where the focus is. */
  private keys(section: Section): string {
    const key = (k: string, label: string) => `${theme.muted(k)} ${theme.dim(label)}`;
    const keys: string[] = [];
    const transcript = (section.kind === "agent" || (section.kind === "room" && section.room)) && this.target();
    const toggles = transcript
      ? [
          key("e", `${this.options.expanded ? "Collapse" : "Expand"} output`),
          key("t", `${this.options.thinking ? "Hide" : "Show"} thinking`),
        ]
      : [];
    if (this.focus === "sidebar") keys.push(key("↑↓", "Select"), key("→", "Open"));
    else if (this.focus === "list") {
      const page = section.kind === "page" ? this.pageNodes()[this.item] : undefined;
      const open = page?.below ? "Open" : section.kind === "sandbox" ? "Files" : "Read";
      keys.push(key("↑↓", "Select"));
      if (this.hasDetail()) keys.push(key("→", open));
      if (this.selectedTask()?.room !== undefined) keys.push(key("⏎", "Open room"));
      keys.push(...toggles, key("←", this.inside.length ? "Up" : "Back"));
    } else if (section.kind === "sandbox" && !this.files.open) {
      const entry = this.entries()[this.files.item];
      keys.push(key("↑↓", "Select"));
      if (entry) keys.push(key("→", entry.kind === "folder" ? "Open" : "Read"));
      keys.push(key("←", this.files.folders.length ? "Up" : "Back"));
    } else {
      keys.push(key("↑↓", "Scroll"));
      keys.push(...toggles, key("←", this.files.open ? "Close" : "Back"));
    }
    return [...keys, key("q", "Quit")].join(theme.dim(" · "));
  }

  // ── navigation ─────────────────────────────────────────────────────────────

  private move(step: number): void {
    const kind = this.current()?.kind;
    if (this.focus === "detail" && kind === "sandbox" && !this.files.open)
      this.files.item = clamp(this.files.item + step, this.entries().length);
    else if (this.focus === "detail")
      scrollBy(this.files.open ? this.files.scroll : this.scroll, step, kind === "agent" || kind === "room");
    else if (this.focus === "sidebar" && this.board) {
      this.section = clamp(this.section + step, sections(this.board).length);
      this.item = 0;
      this.inside = [];
      this.resetDetail();
    } else {
      this.item = clamp(this.item + step, this.items().length);
      this.resetDetail();
    }
  }

  /**
   * `→`: from the sidebar to the list; from a row to what it opens. A page with pages under it goes down a level;
   * a folder of a sandbox opens, and so does a file, to read; anything else focuses the detail, to scroll.
   */
  private forward(): void {
    if (this.focus === "sidebar") this.focus = "list";
    else if (this.focus === "detail" && this.current()?.kind === "sandbox" && !this.files.open) {
      const entry = this.entries()[this.files.item];
      if (entry?.kind === "folder") {
        this.files.folders.push(entry.name);
        this.files.cameFrom.push(this.files.item);
        this.files.item = 0;
      } else if (entry) {
        this.files.open = entry.name;
        this.files.scroll = scrollTop();
      }
    } else if (this.focus !== "list") return;
    else if (this.pageNodes()[this.item]?.below) {
      this.inside.push({ path: this.pageNodes()[this.item]?.path ?? "", item: this.item });
      this.item = 0;
      this.resetDetail();
    } else if (this.hasDetail()) this.focus = "detail";
  }

  /** `←`: closes a file, goes up a folder or a level of pages, else back a column. */
  private back(): void {
    const ex = this.files;
    if (this.focus === "detail" && ex.open) ex.open = undefined;
    else if (this.focus === "detail" && ex.folders.length) {
      ex.folders.pop();
      ex.item = ex.cameFrom.pop() ?? 0;
    } else if (this.focus === "detail") this.focus = "list";
    else if (this.focus === "list" && this.inside.length) {
      this.item = this.inside.pop()?.item ?? 0;
      this.resetDetail();
    } else this.focus = "sidebar";
  }

  /** Tab goes round the columns, through the detail when something is selected. */
  private nextFocus(): Focus {
    const order: Focus[] = ["sidebar", "list"];
    if (this.hasDetail()) order.push("detail");
    return order[(order.indexOf(this.focus) + 1) % order.length] ?? "sidebar";
  }

  /** From a task to its room, among all rooms. */
  private openRoom(id: number): void {
    const board = this.board;
    if (!board) return;
    this.section = sections(board).findIndex((s) => s.kind === "room" && !s.room);
    this.item = Math.max(
      0,
      roomsOf(board).findIndex((room) => room.id === id),
    );
    this.inside = [];
    this.resetDetail();
  }

  /** A room at work's people: its manager first, as a session (`manager-3`), then its sessions. */
  private people(room: Room): Session[] {
    const sessions = this.board?.sessions.filter((session) => session.room === room.id) ?? [];
    return [managerSession(room), ...sessions];
  }

  /** Every room's sandbox, running first, then stopped, each newest first. */
  private sandboxes() {
    const board = this.board;
    if (!board) return [];
    const running = (id: string) => board.runningSandboxes.includes(id);
    return board.sandboxes.toSorted(
      (a, b) => Number(running(b.id)) - Number(running(a.id)) || b.createdAt - a.createdAt,
    );
  }

  /** Whether the right has something to focus: a room, session, task, page or sandbox is selected. */
  private hasDetail(): boolean {
    return Boolean(this.selectedTask() || this.target());
  }

  /**
   * A new selection starts at the top, or at the newest line for transcripts and rooms, which follow it until
   * scrolled up. A sandbox's files start at its top folder.
   */
  private resetDetail(): void {
    const kind = this.current()?.kind;
    this.scroll = kind === "agent" || kind === "room" ? scrollEnd() : scrollTop();
    this.files = explorer();
  }

  // ── selection ──────────────────────────────────────────────────────────────

  private current(): Section | undefined {
    return this.board && sections(this.board)[this.section];
  }

  private items(): unknown[] {
    const section = this.current();
    if (!this.board || !section) return [];
    switch (section.kind) {
      case "agent":
        return sessionsOf(this.board, section.agent.name);
      case "status":
        return tasksOf(this.board, section.status.name);
      case "room":
        return section.room ? this.people(section.room) : roomsOf(this.board);
      case "page":
        return this.pageNodes();
      case "sandbox":
        return this.sandboxes();
    }
  }

  private selectedTask() {
    const section = this.current();
    return this.board && section?.kind === "status" ? tasksOf(this.board, section.status.name)[this.item] : undefined;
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
    const nodes = this.pageNodes();
    return nodes.length ? nodes[this.item] : pageNode(this.board.pages, inside);
  }

  /** The entries of the sandbox folder the explorer is in, once read. */
  private entries() {
    const shown = this.live()?.value as SandboxPath | undefined;
    return this.current()?.kind === "sandbox" && shown?.kind === "folder" ? shown.entries : [];
  }

  // ── live data ──────────────────────────────────────────────────────────────

  /** Follows the board; when the server goes away, as on `board restart`, tries again every second until it's back. */
  private async followBoard(): Promise<void> {
    const { signal } = this.connection;
    let first = true;
    while (!signal.aborted) {
      try {
        for await (const board of await this.client.board({ workspace: this.workspace }, { signal })) {
          this.board = board;
          this.disconnected = false;
          colorNames(board);
          if (first) this.resetDetail();
          first = false;
          // Sections and items come and go (`board.yaml` changes on restart); keep the selection on ones that exist.
          this.section = clamp(this.section, sections(board).length);
          // A page the list was inside may be gone: go back up to one that still has pages.
          while (this.inside.length && !this.pageNodes().length) this.item = this.inside.pop()?.item ?? 0;
          this.item = clamp(this.item, this.items().length);
          if (!this.hasDetail() && this.focus !== "sidebar") this.focus = "list";
          this.followSelected();
          this.tui.requestRender();
        }
      } catch {
        // A failed stream is shown as disconnected, just like a closed stream.
      }
      if (signal.aborted) return;
      if (!this.disconnected) {
        this.disconnected = true;
        // Follow the selection again once the board is back.
        this.followed?.stop.abort();
        this.followed = undefined;
        this.tui.requestRender();
      }
      await Bun.sleep(1000);
    }
  }

  /** Follows the selected room, session, page or sandbox folder, and stops following the one before. */
  private followSelected(): void {
    const target = this.target();
    if (same(target, this.followed?.target)) return;
    this.followed?.stop.abort();
    this.followed = target && { target, stop: new AbortController() };
    if (this.followed) void this.follow(this.followed);
  }

  private async follow(followed: Followed): Promise<void> {
    const { target, stop } = followed;
    const options = { signal: stop.signal };
    try {
      for await (const value of await this.watch(target, options)) {
        if (stop.signal.aborted) return;
        followed.value = value;
        this.tui.requestRender();
      }
    } catch {
      // Keep the board usable if only this stream fails.
    }
    if (stop.signal.aborted) return;
    followed.unavailable = true;
    this.tui.requestRender();
  }

  private watch(target: Target, options: { signal: AbortSignal }): Promise<AsyncIterable<Followed["value"]>> {
    const workspace = this.workspace;
    switch (target.kind) {
      case "session":
        return this.client.session({ workspace, id: target.id }, options);
      case "page":
        return this.client.page({ workspace, path: target.id }, options);
      case "sandbox":
        return this.client.sandbox({ workspace, room: target.room, path: target.path }, options);
    }
  }

  /** The selected room's manager, session, page, or the folder or file of the selected sandbox. */
  private target(): Target | undefined {
    const section = this.current();
    if (!this.board || !section) return undefined;
    switch (section.kind) {
      case "agent": {
        const session = sessionsOf(this.board, section.agent.name)[this.item];
        return session && { kind: "session", id: session.id };
      }
      case "room": {
        const id = section.room ? this.people(section.room)[this.item]?.id : roomsOf(this.board)[this.item];
        if (typeof id === "string") return { kind: "session", id };
        return id && { kind: "session", id: managerOf(id) };
      }
      case "page": {
        const page = this.selectedPage()?.page;
        return page && { kind: "page", id: page.path };
      }
      case "sandbox": {
        const sandbox = this.sandboxes()[this.item];
        return sandbox && { kind: "sandbox", room: sandbox.room, path: explorerPath(this.files) };
      }
      case "status":
        return undefined;
    }
  }

  /** The followed stream, while it's still the selected one. */
  private live(): Followed | undefined {
    return same(this.target(), this.followed?.target) ? this.followed : undefined;
  }
}

function same(a: Target | undefined, b: Target | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
