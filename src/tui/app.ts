import { homedir } from "node:os";
import { type Component, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Board, BoardClient, ConversationView, Message, SandboxPath, Session } from "../contract/index.ts";
import { address } from "../format.ts";
import { theme } from "../theme.ts";
import {
  type PageNode,
  pageNode,
  pagesUnder,
  sandboxesOf,
  sandboxState,
  sessionState,
  sessionsOf,
  tasksOf,
  threadsOf,
} from "./data.ts";
import { type Column, renderFrame, type Scroll, scrollBy, scrollEnd, scrollTop } from "./frame.ts";
import { colorAgents, SPINNER_INTERVAL_MS } from "./style.ts";
import { clamp } from "./text.ts";
import { sessionDetail, sessionList } from "./views/agents.ts";
import { threadDetail, threadList } from "./views/channels.ts";
import { pageDetail, pageList } from "./views/pages.ts";
import { type Explorer, explorer, explorerPath, sandboxDetail, sandboxList } from "./views/sandboxes.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import type { TranscriptOptions } from "./views/transcript.ts";

/** The sidebar, the middle list, the detail on the right, or the comments under a task. */
type Focus = "sidebar" | "list" | "detail" | "comments";

/** What the detail column follows live: a session's transcript, a thread's messages, a page's text or a sandbox's files. */
type Target = { kind: "session" | "thread" | "page"; id: string } | { kind: "sandbox"; id: string; path: string };

interface Followed {
  target: Target;
  value?: ConversationView | Message[] | string | SandboxPath;
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The whole screen. Follows the board, and the selected session, thread, page or sandbox folder; owns what is selected
 * and focused, and turns keys into changes of both.
 */
export class App implements Component {
  private board: Board | undefined;
  // Design: the TUI opens on the first agent's sessions with the list focused, so `↑↓` work at once.
  private focus: Focus = "list";
  private section = 0;
  private item = 0;
  /** In a page section: the pages `→` went into below the top-level one, and the row each was on, for `←`. */
  private inside: { path: string; item: number }[] = [];
  /** The detail's scrolling part; on a task page, its top half. */
  private scroll: Scroll = scrollEnd();
  private comments: Scroll = scrollEnd();
  private files: Explorer = explorer();
  private readonly options: TranscriptOptions = { expanded: false, thinking: false };
  private followed: Followed | undefined;
  private readonly connection = new AbortController();
  private ticker?: ReturnType<typeof setInterval>;
  private disconnected = false;

  constructor(
    private readonly tui: TUI,
    private readonly client: BoardClient,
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
    const sidebar = sidebarColumn(board, sections(board), this.section, this.focus === "sidebar");
    const frame = renderFrame([sidebar, ...this.columns(board, section)], width, this.tui.terminal.rows - 1, {
      title: `${theme.strong(board.name)} ${theme.dim("·")} ${theme.muted(board.cwd.replace(homedir(), "~"))}`,
      status: theme.dim(
        `Tasks ${board.tasks.length} · Sessions ${board.sessions.length} · Running ${board.busy.length} · Sandboxes ${board.sandboxes.length}`,
      ),
      dropFirst: this.focus !== "sidebar",
    });
    return [...frame, ` ${this.keys(section)}`].map((line) => truncateToWidth(line, width, ""));
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));
    if (is("q", "ctrl+c")) {
      this.quit();
      return;
    }
    if (!this.board) return;
    const session = this.focus === "list" ? this.selectedTask()?.assignees[0] : undefined;

    if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("enter") && session) this.openSession(session);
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
        return [
          sessionList(sessions, state, this.item, listFocused),
          sessionDetail({
            agent: section.agent,
            session,
            state: session && state(session),
            view: followed?.value as ConversationView | undefined,
            unavailable,
            options: this.options,
            scroll: this.scroll,
            focused,
          }),
        ];
      }
      case "status": {
        const tasks = tasksOf(board, section.status.name);
        const { kind } = section.status;
        return [
          taskList(tasks, kind, this.item, listFocused, section.status.name),
          taskDetail({
            task: tasks[this.item],
            kind,
            // Comments come with the `board_comment` tool; until then every task has none.
            comments: [],
            scroll: { task: this.scroll, comments: this.comments },
            focus: focused ? "task" : this.focus === "comments" ? "comments" : undefined,
          }),
        ];
      }
      case "channel": {
        const threads = threadsOf(board, section.channel.name);
        return [
          threadList(threads, this.item, listFocused),
          threadDetail(
            section.channel,
            threads[this.item],
            followed?.value as Message[] | undefined,
            new Set(board.busy),
            unavailable,
            this.scroll,
            focused,
          ),
        ];
      }
      case "page":
        return [
          pageList(this.pageNodes(), this.item, listFocused),
          pageDetail(this.selectedPage(), board.pages, followed?.value as string | undefined, this.scroll, focused),
        ];
      case "template": {
        const sandboxes = sandboxesOf(board, section.template.name);
        const sandbox = sandboxes[this.item];
        return [
          sandboxList(sandboxes, (s) => sandboxState(board, s), this.item, listFocused),
          sandboxDetail({
            sandbox,
            template: section.template,
            state: sandbox && sandboxState(board, sandbox),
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
    const transcript = section.kind === "agent" && this.target();
    const toggles = transcript
      ? [
          key("e", `${this.options.expanded ? "Collapse" : "Expand"} output`),
          key("t", `${this.options.thinking ? "Hide" : "Show"} thinking`),
        ]
      : [];
    if (this.focus === "sidebar") keys.push(key("↑↓", "Select"), key("→", "Open"));
    else if (this.focus === "list") {
      const page = section.kind === "page" ? this.pageNodes()[this.item] : undefined;
      const open = page?.below ? "Open" : section.kind === "template" ? "Files" : "Read";
      keys.push(key("↑↓", "Select"));
      if (this.hasDetail()) keys.push(key("→", open));
      if (this.selectedTask()?.assignees.length) keys.push(key("⏎", "Open session"));
      keys.push(...toggles, key("←", this.inside.length ? "Up" : "Back"));
    } else if (this.focus === "comments") keys.push(key("↑↓", "Scroll"), key("tab", "Sidebar"), key("←", "Back"));
    else if (section.kind === "template" && !this.files.open) {
      const entry = this.entries()[this.files.item];
      keys.push(key("↑↓", "Select"));
      if (entry) keys.push(key("→", entry.kind === "folder" ? "Open" : "Read"));
      keys.push(key("←", this.files.folders.length ? "Up" : "Back"));
    } else {
      keys.push(key("↑↓", "Scroll"));
      if (section.kind === "status") keys.push(key("tab", "Comments"));
      keys.push(...toggles, key("←", this.files.open ? "Close" : "Back"));
    }
    return [...keys, key("q", "Quit")].join(theme.dim(" · "));
  }

  // ── navigation ─────────────────────────────────────────────────────────────

  private move(step: number): void {
    const kind = this.current()?.kind;
    if (this.focus === "comments") scrollBy(this.comments, step, true);
    else if (this.focus === "detail" && kind === "template" && !this.files.open)
      this.files.item = clamp(this.files.item + step, this.entries().length);
    else if (this.focus === "detail")
      scrollBy(this.files.open ? this.files.scroll : this.scroll, step, kind === "agent" || kind === "channel");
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
    else if (this.focus === "detail" && this.current()?.kind === "template" && !this.files.open) {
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
    } else if (this.focus === "detail" || this.focus === "comments") this.focus = "list";
    else if (this.focus === "list" && this.inside.length) {
      this.item = this.inside.pop()?.item ?? 0;
      this.resetDetail();
    } else this.focus = "sidebar";
  }

  /** Tab goes round the columns, through the detail when something is selected, and both halves of a task page. */
  private nextFocus(): Focus {
    const order: Focus[] = ["sidebar", "list"];
    if (this.hasDetail()) order.push("detail");
    if (this.selectedTask()) order.push("comments");
    return order[(order.indexOf(this.focus) + 1) % order.length] ?? "sidebar";
  }

  /** From a task to its assignee's session. */
  private openSession(id: string): void {
    const board = this.board;
    const session = board?.sessions.find((s) => s.id === id);
    if (!board || !session) return;
    this.section = sections(board).findIndex((s) => s.kind === "agent" && s.agent.name === session.agent);
    this.item = sessionsOf(board, session.agent).indexOf(session);
    this.inside = [];
    this.resetDetail();
  }

  /** Whether the right has something to focus: a session, thread, task, page or sandbox is selected. */
  private hasDetail(): boolean {
    return Boolean(this.selectedTask() || this.target());
  }

  /**
   * A new selection starts at the top, or at the newest line for transcripts and threads, which follow it until
   * scrolled up; comments always start at the newest. A sandbox's files start at its top folder.
   */
  private resetDetail(): void {
    const kind = this.current()?.kind;
    this.scroll = kind === "agent" || kind === "channel" ? scrollEnd() : scrollTop();
    this.comments = scrollEnd();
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
      case "channel":
        return threadsOf(this.board, section.channel.name);
      case "page":
        return this.pageNodes();
      case "template":
        return sandboxesOf(this.board, section.template.name);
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
    return this.current()?.kind === "template" && shown?.kind === "folder" ? shown.entries : [];
  }

  // ── live data ──────────────────────────────────────────────────────────────

  /** Follows the board; when the server goes away, as on `board restart`, tries again every second until it's back. */
  private async followBoard(): Promise<void> {
    const { signal } = this.connection;
    let first = true;
    while (!signal.aborted) {
      try {
        for await (const board of await this.client.board(undefined, { signal })) {
          this.board = board;
          this.disconnected = false;
          colorAgents(board.agents.map((agent) => agent.name));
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

  /** Follows the selected session, thread, page or sandbox folder, and stops following the one before. */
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
    switch (target.kind) {
      case "session":
        return this.client.session.watch({ id: target.id }, options);
      case "thread":
        return this.client.thread.watch({ id: target.id }, options);
      case "page":
        return this.client.page.watch({ path: target.id }, options);
      case "sandbox":
        return this.client.sandbox.watch({ id: target.id, path: target.path }, options);
    }
  }

  /** The selected session, thread, page, or the folder or file of the selected sandbox. */
  private target(): Target | undefined {
    const section = this.current();
    if (!this.board || !section) return undefined;
    switch (section.kind) {
      case "agent": {
        const session = sessionsOf(this.board, section.agent.name)[this.item];
        return session && { kind: "session", id: session.id };
      }
      case "channel": {
        const thread = threadsOf(this.board, section.channel.name)[this.item];
        return thread && { kind: "thread", id: address(thread) };
      }
      case "page": {
        const page = this.selectedPage()?.page;
        return page && { kind: "page", id: page.path };
      }
      case "template": {
        const sandbox = sandboxesOf(this.board, section.template.name)[this.item];
        return sandbox && { kind: "sandbox", id: sandbox.id, path: explorerPath(this.files) };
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
