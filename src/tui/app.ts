import { homedir } from "node:os";
import { type Component, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Client, ConversationView } from "../contract.ts";
import { type PageNode, pageNode, pagesUnder } from "../pages.ts";
import { theme } from "../theme.ts";
import type { Board, Room, SandboxPath, Session } from "../types.ts";
import { managerOf, tasksOf } from "./data.ts";
import { type Column, renderFrame, type Scroll, scrollBy, scrollEnd, scrollTop } from "./frame.ts";
import { colorNames, SPINNER_INTERVAL_MS } from "./style.ts";
import { clamp } from "./text.ts";
import { pageDetail, pageList } from "./views/pages.ts";
import { type AgentRow, roomDetail, roomList, sessionDetail } from "./views/rooms.ts";
import { sandboxFile, sandboxList, sandboxRows } from "./views/sandbox.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";

/** The sidebar, the middle list, the detail on the right, a room's Agents list under it, or its sandbox's rows. */
type Focus = "sidebar" | "list" | "detail" | "agents" | "files";

/**
 * What the detail column follows live: a session's transcript, a room's manager (`manager-3`), a page's text, a
 * folder or file in a room's sandbox, or a file's changes there.
 */
type Target = { kind: "session" | "page"; id: string } | { kind: "sandbox" | "patch"; room: number; id: string };

/** A room's sandbox, open in place of its conversation: the folder shown, the folders above it, and an open file. */
interface Files {
  dir: string;
  item: number;
  up: { dir: string; item: number }[];
  open?: { path: string; change: boolean };
}

interface Followed {
  target: Target;
  value?: ConversationView | SandboxPath | string;
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The whole screen, view only. Follows the board, and the selected room or page; owns what is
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
  /** In a room: the selected row of its Agents list, and the session opened from it in place of the manager. */
  private agent = 0;
  private opened: string | undefined;
  /** The shown room's sandbox, while it's open (`s`). */
  private files: Files | undefined;
  /** The detail's scrolling part. */
  private scroll: Scroll = scrollEnd();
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
    // A room has no list: its conversation takes the list's place too.
    const [list, detail] = this.columns(board, section);
    const frame = renderFrame(
      detail ? [sidebar, { ...list, width: listWidth } as Column, detail] : [sidebar, list as Column],
      width,
      this.tui.terminal.rows - 1,
      {
        title: `${theme.strong(`${board.name.charAt(0).toUpperCase()}${board.name.slice(1)}`)} ${theme.dim("·")} ${theme.muted(board.cwd.replace(homedir(), "~"))}`,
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
    else if (is("s") && this.shownRoom() && ["detail", "agents", "files"].includes(this.focus)) this.toggleFiles();
    else if (is("tab")) {
      this.focus = this.nextFocus();
      // The Agents list belongs to the manager's conversation: reaching it leaves an open session.
      if (this.focus === "agents" && this.opened) this.closeSession();
    } else return;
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
      case "status": {
        const tasks = tasksOf(board, section.status.name);
        const { kind } = section.status;
        return [
          taskList(tasks, kind, this.item, listFocused, section.status.name),
          taskDetail({ task: tasks[this.item], kind, scroll: this.scroll, focused }),
        ];
      }
      case "rooms": {
        // Design: the Rooms header shows all rooms on the right; opening one replaces the list with its conversation.
        const rooms = this.allRooms();
        const room = rooms[this.item];
        if ((focused || this.focus === "agents" || this.files) && room)
          return [this.roomColumn(room, followed, unavailable, focused)];
        return [roomList(rooms, (r) => this.running(r).length, this.item, listFocused)];
      }
      case "room":
        // Design: no list for a room; the right is its manager's conversation, or a session opened from its Agents list.
        return [this.roomColumn(section.room, followed, unavailable, focused)];
      case "page":
        return [
          pageList(this.pageNodes(), this.item, listFocused),
          pageDetail(this.selectedPage(), board.pages, followed?.value as string | undefined, this.scroll, focused),
        ];
    }
  }

  /** Every room: open ones, then closed ones, each newest first. */
  private allRooms(): Room[] {
    return (this.board?.rooms ?? []).toSorted((a, b) => Number(!!a.closedAt) - Number(!!b.closedAt) || b.id - a.id);
  }

  /** Who's running in a room: its manager and its sessions. */
  private running(room: Room): string[] {
    const busy = this.board?.busy ?? [];
    return [managerOf(room), ...this.people(room).map((s) => s.id)].filter((id) => busy.includes(id));
  }

  /** A room as its manager's conversation with its Agents list, or as the session opened from that list. */
  private roomColumn(room: Room, followed: Followed | undefined, unavailable: boolean, focused: boolean) {
    const board = this.board;
    const busy = board?.busy ?? [];
    const agents: AgentRow[] = this.people(room).map((session) => ({
      session,
      working: busy.includes(session.id),
      doing: board?.doing[session.id],
      cost: board?.costs[session.id] ?? 0,
    }));
    const sandbox = board?.sandboxes.find((sandbox) => sandbox.room === room.id);
    if (this.files) {
      const { open, dir, item } = this.files;
      const value = followed?.value as SandboxPath | string | undefined;
      if (open) return sandboxFile(room, open.path, value, unavailable, this.scroll, focused);
      const rows = sandboxRows(sandbox?.diff, dir, value as SandboxPath | undefined);
      return sandboxList(room, sandbox, dir, rows, item, this.focus === "files");
    }
    const view = followed?.value as ConversationView | undefined;
    const opened = agents.find((agent) => agent.session.id === this.opened);
    if (opened) return sessionDetail(room, opened, view, unavailable, this.scroll, focused);
    return roomDetail({
      room,
      sandbox,
      cost: agents.reduce((sum, agent) => sum + agent.cost, board?.costs[managerOf(room)] ?? 0),
      view,
      working: busy.includes(managerOf(room)),
      agents,
      ...(this.focus === "agents" && { selected: this.agent }),
      unavailable,
      scroll: this.scroll,
      focused,
    });
  }

  /** Only the keys that work where the focus is. */
  private keys(section: Section): string {
    const key = (k: string, label: string) => `${theme.muted(k)} ${theme.dim(label)}`;
    const keys: string[] = [];
    if (this.focus === "sidebar") keys.push(key("↑↓", "Select"), key("→", "Open"));
    else if (this.focus === "list") {
      const page = section.kind === "page" ? this.pageNodes()[this.item] : undefined;
      const open = page?.below ? "Open" : "Read";
      keys.push(key("↑↓", "Select"));
      if (this.hasDetail()) keys.push(key("→", open));
      if (this.selectedTask()?.room !== undefined) keys.push(key("⏎", "Open room"));
      keys.push(key("←", this.inside.length ? "Up" : "Back"));
    } else if (this.focus === "agents") {
      keys.push(key("↑↓", "Select"), key("→", "Open"), key("s", "Sandbox"), key("←", "Back"));
    } else if (this.focus === "files") {
      keys.push(key("↑↓", "Select"), key("→", "Open"), key("←", this.files?.up.length ? "Up" : "Back"));
      keys.push(key("s", "Conversation"));
    } else {
      keys.push(key("↑↓", "Scroll"));
      if (this.roomAgents().length && !this.opened && !this.files) keys.push(key("tab", "Agents"));
      if (this.shownRoom() && !this.files) keys.push(key("s", "Sandbox"));
      keys.push(key("←", this.files ? "Files" : this.opened ? "Manager" : "Back"));
    }
    return [...keys, key("q", "Quit")].join(theme.dim(" · "));
  }

  // ── navigation ─────────────────────────────────────────────────────────────

  private move(step: number): void {
    const kind = this.current()?.kind;
    if (this.focus === "detail") scrollBy(this.scroll, step, kind === "room" || kind === "rooms");
    else if (this.focus === "agents") this.agent = clamp(this.agent + step, this.roomAgents().length);
    else if (this.focus === "files" && this.files)
      this.files.item = clamp(this.files.item + step, this.fileRows().length);
    else if (this.focus === "sidebar" && this.board) {
      this.section = clamp(this.section + step, sections(this.board).length);
      this.item = 0;
      this.agent = 0;
      this.opened = undefined;
      this.files = undefined;
      this.inside = [];
      this.resetDetail();
      this.followSelected();
    } else {
      this.item = clamp(this.item + step, this.items().length);
      this.agent = 0;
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
    else if (this.focus === "sidebar") this.focus = this.current()?.kind === "room" ? "detail" : "list";
    else if (this.focus === "files") this.openFile();
    else if (this.focus === "agents") {
      this.opened = this.roomAgents()[this.agent]?.id;
      this.focus = "detail";
      this.resetDetail();
    } else if (this.focus !== "list") return;
    else if (this.pageNodes()[this.item]?.below) {
      this.inside.push({ path: this.pageNodes()[this.item]?.path ?? "", item: this.item });
      this.item = 0;
      this.resetDetail();
    } else if (this.hasDetail()) this.focus = "detail";
  }

  /** `←`: from a session to its room's Agents list, from that list to the conversation, up a level of pages, else back a column. */
  private back(): void {
    if (this.files) this.closeFile();
    else if (this.opened) {
      this.closeSession();
      this.focus = "agents";
    } else if (this.focus === "agents") this.focus = "detail";
    else if (this.focus === "detail") this.focus = this.current()?.kind === "room" ? "sidebar" : "list";
    else if (this.focus === "list" && this.inside.length) {
      this.item = this.inside.pop()?.item ?? 0;
      this.resetDetail();
    } else this.focus = "sidebar";
  }

  /** Tab goes round the columns, through the detail when something is selected. */
  private nextFocus(): Focus {
    const order: Focus[] = this.current()?.kind === "room" ? ["sidebar"] : ["sidebar", "list"];
    // The sandbox stands in for the conversation and its Agents list.
    if (this.files) return this.focus === "sidebar" ? (this.files.open ? "detail" : "files") : "sidebar";
    if (this.hasDetail()) order.push("detail");
    if (this.roomAgents().length) order.push("agents");
    return order[(order.indexOf(this.focus) + 1) % order.length] ?? "sidebar";
  }

  /** From a task to its room. */
  private openRoom(id: number): void {
    const board = this.board;
    if (!board) return;
    const all = sections(board);
    const index = all.findIndex((s) => s.kind === "room" && s.room.id === id);
    const item = index < 0 ? this.allRooms().findIndex((room) => room.id === id) : 0;
    if (item < 0) return;
    this.section = index < 0 ? all.findIndex((s) => s.kind === "rooms") : index;
    this.item = item;
    this.agent = 0;
    this.opened = undefined;
    this.files = undefined;
    this.focus = "detail";
    this.inside = [];
    this.resetDetail();
  }

  /** The room on the right: the room section's, or the one selected under Rooms. */
  private shownRoom(): Room | undefined {
    const section = this.current();
    if (section?.kind === "room") return section.room;
    return section?.kind === "rooms" ? this.allRooms()[this.item] : undefined;
  }

  /** The sessions in the shown room's Agents list. */
  private roomAgents(): Session[] {
    const room = this.shownRoom();
    return room ? this.people(room) : [];
  }

  /** Back from a session to its room's manager. */
  private closeSession(): void {
    this.opened = undefined;
    this.resetDetail();
  }

  /** `s`: the shown room's sandbox in place of its conversation, and back. */
  private toggleFiles(): void {
    this.opened = undefined;
    this.files = this.files ? undefined : { dir: "", item: 0, up: [] };
    this.focus = this.files ? "files" : "detail";
    this.resetDetail();
  }

  /** The rows of the open sandbox: the room's changes at its top, then the folder's entries. */
  private fileRows() {
    const room = this.shownRoom();
    const sandbox = room && this.board?.sandboxes.find((sandbox) => sandbox.room === room.id);
    const folder = this.live()?.value as SandboxPath | undefined;
    return this.files ? sandboxRows(sandbox?.diff, this.files.dir, folder) : [];
  }

  /** `→` on a sandbox row: a change opens its diff, a folder goes in, a file opens its text. */
  private openFile(): void {
    const files = this.files;
    const row = this.fileRows()[files?.item ?? 0];
    if (!files || !row) return;
    const path = (name: string) => (files.dir ? `${files.dir}/${name}` : name);
    if (row.kind === "change") files.open = { path: row.change.path, change: true };
    else if (row.kind === "file") files.open = { path: path(row.name), change: false };
    else {
      files.up.push({ dir: files.dir, item: files.item });
      files.dir = path(row.name);
      files.item = 0;
      return;
    }
    this.focus = "detail";
    this.scroll = scrollTop();
  }

  /** `←` in the sandbox: closes a file, goes up a folder, else back to the conversation. */
  private closeFile(): void {
    const files = this.files;
    if (!files) return;
    if (files.open) files.open = undefined;
    else if (files.up.length) Object.assign(files, files.up.pop());
    else {
      this.toggleFiles();
      return;
    }
    this.focus = "files";
  }

  /** The sessions of the agents a room's manager runs. */
  private people(room: Room): Session[] {
    return this.board?.sessions.filter((session) => session.room === room.id) ?? [];
  }

  /** Whether the right has something to focus: a room, session, task, page or sandbox is selected. */
  private hasDetail(): boolean {
    return Boolean(this.selectedTask() || this.target());
  }

  /**
   * A new selection starts at the top, or at the newest line for transcripts and rooms, which follow it until
   * scrolled up.
   */
  private resetDetail(): void {
    const kind = this.current()?.kind;
    this.scroll = kind === "room" || kind === "rooms" ? scrollEnd() : scrollTop();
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
        return tasksOf(this.board, section.status.name);
      case "rooms":
        return this.allRooms();
      case "room":
        return [];
      case "page":
        return this.pageNodes();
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
          this.agent = clamp(this.agent, this.roomAgents().length);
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
        return this.client.sandbox({ workspace, room: target.room, path: target.id }, options);
      case "patch":
        return this.client.patch({ workspace, room: target.room, path: target.id }, options);
    }
  }

  /** The selected room's manager or page. */
  private target(): Target | undefined {
    const section = this.current();
    if (!this.board || !section) return undefined;
    switch (section.kind) {
      case "rooms":
      case "room": {
        const room = this.shownRoom();
        if (!room) return undefined;
        const { files } = this;
        if (files?.open) return { kind: files.open.change ? "patch" : "sandbox", room: room.id, id: files.open.path };
        if (files) return { kind: "sandbox", room: room.id, id: files.dir };
        return { kind: "session", id: this.opened ?? managerOf(room) };
      }
      case "page": {
        const page = this.selectedPage()?.page;
        return page && { kind: "page", id: page.path };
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
