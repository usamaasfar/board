import { homedir } from "node:os";
import { type Component, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Board, BoardClient, ConversationView, Message, Sandbox, Session } from "../contract/index.ts";
import { address } from "../format.ts";
import { theme } from "../theme.ts";
import {
  type PageNode,
  pageNode,
  pagesUnder,
  sandboxState,
  sessionState,
  sessionsOf,
  tasksOf,
  threadsOf,
} from "./data.ts";
import { type Column, renderFrame, type Scroll, scrollBy } from "./frame.ts";
import { colorAgents, SPINNER_INTERVAL_MS } from "./style.ts";
import { clamp } from "./text.ts";
import { sessionDetail, sessionList } from "./views/agents.ts";
import { threadDetail, threadList } from "./views/channels.ts";
import { pageDetail, pageList } from "./views/pages.ts";
import { sandboxDetail, sandboxList } from "./views/sandboxes.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import type { TranscriptOptions } from "./views/transcript.ts";

/** The sidebar, the middle list, or the detail on the right, which scrolls. */
type Focus = "sidebar" | "list" | "detail";

/** What the detail column follows live: a session's transcript, a thread's messages or a page's text. */
type Target = { kind: "session" | "thread" | "page"; id: string };

interface Followed {
  target: Target;
  value?: ConversationView | Message[] | string;
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The whole screen. Follows the board, and the transcript of the selected session or the messages of the selected
 * thread; owns what is selected and focused, and turns keys into changes of both.
 */
export class App implements Component {
  private board: Board | undefined;
  // Design: the TUI opens on the first agent's sessions with the list focused, so `↑↓` work at once.
  private focus: Focus = "list";
  private section = -1;
  private item = 0;
  /** In a page section: the pages `→` went into below the top-level one, and the row each was on, for `←`. */
  private inside: { path: string; item: number }[] = [];
  private scroll: Scroll = { offset: "end", max: 0 };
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
    const section = board && sections(board)[this.section];
    if (!board || !section) return [];
    const sidebar = sidebarColumn(board, sections(board), this.section, this.focus === "sidebar");
    const frame = renderFrame([sidebar, ...this.columns(board, section)], width, this.tui.terminal.rows - 1, {
      title: `${theme.strong(board.name)} ${theme.dim("·")} ${theme.muted(board.cwd.replace(homedir(), "~"))}`,
      status: theme.dim(
        `Tasks ${board.tasks.length} · Sessions ${board.sessions.length} · Running ${board.busy.length} · Sandboxes ${board.runningSandboxes.length}/${board.sandboxes.length}`,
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
    const task = this.selectedTask();

    if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("enter") && this.focus === "list" && task?.assignees.length) this.openSession(task.assignees[0]);
    else if (is("right", "l", "enter")) this.forward();
    else if (is("left", "h", "escape")) this.back();
    else if (is("tab")) this.focus = this.nextFocus();
    else if (is("e")) this.options.expanded = !this.options.expanded;
    else if (is("t")) this.options.thinking = !this.options.thinking;
    else return;
    this.followSelected();
  }

  // ── columns ────────────────────────────────────────────────────────────────

  /** The list and detail columns for the selected sidebar entry. */
  private columns(board: Board, section: Section): Column[] {
    const focused = this.focus === "list";
    const busy = new Set(board.busy);
    const followed = this.current();
    switch (section.kind) {
      case "channel": {
        const threads = threadsOf(board, section.channel.name);
        return [
          threadList(threads, busy, this.item, focused),
          threadDetail(
            section.channel,
            threads[this.item],
            followed?.value as Message[] | undefined,
            busy,
            Boolean(followed?.unavailable),
            this.scroll,
            this.focus === "detail",
          ),
        ];
      }
      case "status": {
        const tasks = tasksOf(board, section.status.name);
        const { kind } = section.status;
        return [
          taskList(tasks, kind, this.item, focused, section.status.name),
          taskDetail(tasks[this.item], kind, this.scroll, this.focus === "detail"),
        ];
      }
      case "sandboxes": {
        const sandbox = board.sandboxes[this.item];
        const state = (s: Sandbox) => sandboxState(board, s);
        return [
          sandboxList(board.sandboxes, state, this.item, focused),
          sandboxDetail(
            sandbox,
            board.templates.find((template) => template.name === sandbox?.template),
            sandbox && state(sandbox),
            this.scroll,
            this.focus === "detail",
          ),
        ];
      }
      case "page":
        return [
          pageList(this.pageNodes(), this.item, focused),
          pageDetail(
            this.selectedPage(),
            board.pages,
            followed?.value as string | undefined,
            this.scroll,
            this.focus === "detail",
          ),
        ];
      case "agent": {
        const sessions = sessionsOf(board, section.agent.name);
        const session = sessions[this.item];
        const state = (s: Session) => sessionState(board, s);
        return [
          sessionList(sessions, state, this.item, focused),
          sessionDetail({
            agent: section.agent,
            session,
            state: session && state(session),
            view: followed?.value as ConversationView | undefined,
            unavailable: Boolean(followed?.unavailable),
            options: this.options,
            scroll: this.scroll,
            focused: this.focus === "detail",
          }),
        ];
      }
    }
  }

  /** Only the keys that work where the focus is. */
  private keys(section: Section): string {
    const key = (k: string, label: string) => `${theme.muted(k)} ${theme.dim(label)}`;
    const task = this.selectedTask();
    const page = section.kind === "page" ? this.selectedPage() : undefined;
    const keys =
      this.focus === "sidebar"
        ? [key("↑↓", "Select"), key("→", "Open")]
        : [
            key("↑↓", this.focus === "detail" ? "Scroll" : "Select"),
            ...(this.focus === "list" && page?.below
              ? [key("→", "Open")]
              : this.focus === "list" && this.hasDetail()
                ? [key("→", "Read")]
                : []),
            ...(this.focus === "list" && task?.assignees.length ? [key("⏎", "Open session")] : []),
            ...(section.kind === "agent" && this.target()
              ? [
                  key("e", `${this.options.expanded ? "Collapse" : "Expand"} output`),
                  key("t", `${this.options.thinking ? "Hide" : "Show"} thinking`),
                ]
              : []),
            key("←", this.focus === "list" && this.inside.length ? "Up" : "Back"),
          ];
    return [...keys, key("q", "Quit")].join(theme.dim(" · "));
  }

  // ── navigation ─────────────────────────────────────────────────────────────

  private move(step: number): void {
    if (this.focus === "detail") {
      scrollBy(this.scroll, step);
      return;
    }
    if (this.focus === "sidebar" && this.board) {
      this.section = clamp(this.section + step, sections(this.board).length);
      this.item = 0;
      this.inside = [];
    } else this.item = clamp(this.item + step, this.items().length);
    this.resetScroll();
  }

  /**
   * `→`: from the sidebar to the list; from a row to what it opens. A page with pages under it goes down a level;
   * anything else opens on the right, to scroll.
   */
  private forward(): void {
    if (this.focus === "sidebar") this.focus = "list";
    else if (this.focus !== "list") return;
    else {
      const node = this.pageNodes()[this.item];
      if (node?.below) {
        this.inside.push({ path: node.path, item: this.item });
        this.item = 0;
        this.resetScroll();
      } else if (this.hasDetail()) this.focus = "detail";
    }
  }

  /** `←`: from the detail to the list, up a level of pages, else to the sidebar. */
  private back(): void {
    if (this.focus === "detail") this.focus = "list";
    else if (this.focus === "list" && this.inside.length) {
      this.item = this.inside.pop()?.item ?? 0;
      this.resetScroll();
    } else this.focus = "sidebar";
  }

  /** Tab goes round the columns, through the detail when something is selected. */
  private nextFocus(): Focus {
    const order: Focus[] = this.hasDetail() ? ["sidebar", "list", "detail"] : ["sidebar", "list"];
    return order[(order.indexOf(this.focus) + 1) % order.length] ?? "sidebar";
  }

  /** From a task to its assignee's session. */
  private openSession(id: string | undefined): void {
    const board = this.board;
    const session = board?.sessions.find((s) => s.id === id);
    if (!board || !session) return;
    this.section = sections(board).findIndex((s) => s.kind === "agent" && s.agent.name === session.agent);
    this.item = sessionsOf(board, session.agent).indexOf(session);
    this.inside = [];
    this.resetScroll();
  }

  /** Whether the detail on the right has something to scroll: a session, thread, task, sandbox or page is selected. */
  private hasDetail(): boolean {
    const section = this.board && sections(this.board)[this.section];
    return Boolean(this.selectedTask() || this.target() || (section?.kind === "sandboxes" && this.items().length));
  }

  /**
   * A new selection starts at the top, or at the newest line for transcripts and threads, which follow it until
   * scrolled up.
   */
  private resetScroll(): void {
    const kind = this.board && sections(this.board)[this.section]?.kind;
    this.scroll = { offset: kind === "agent" || kind === "channel" ? "end" : 0, max: 0 };
  }

  private items(): unknown[] {
    const section = this.board && sections(this.board)[this.section];
    if (!this.board || !section) return [];
    switch (section.kind) {
      case "channel":
        return threadsOf(this.board, section.channel.name);
      case "status":
        return tasksOf(this.board, section.status.name);
      case "agent":
        return sessionsOf(this.board, section.agent.name);
      case "sandboxes":
        return this.board.sandboxes;
      case "page":
        return this.pageNodes();
    }
  }

  /** In a page section, the path the list is inside: the top-level one at first, then the ones `→` went into. */
  private insidePath(): string | undefined {
    const section = this.board && sections(this.board)[this.section];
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

  private selectedTask() {
    const section = this.board && sections(this.board)[this.section];
    return this.board && section?.kind === "status" ? tasksOf(this.board, section.status.name)[this.item] : undefined;
  }

  // ── live data ──────────────────────────────────────────────────────────────

  /** Follows the board; when the server goes away, as on `board restart`, tries again every second until it's back. */
  private async followBoard(): Promise<void> {
    const { signal } = this.connection;
    while (!signal.aborted) {
      try {
        for await (const board of await this.client.board(undefined, { signal })) {
          this.board = board;
          this.disconnected = false;
          colorAgents(board.agents.map((agent) => agent.name));
          if (this.section < 0)
            this.section = Math.max(
              0,
              sections(board).findIndex((s) => s.kind === "agent"),
            );
          // Sections and items come and go (`board.yaml` changes on restart); keep the selection on ones that exist.
          this.section = clamp(this.section, sections(board).length);
          // A page the list was inside may be gone: go back up to one that still has pages.
          while (this.inside.length && !this.pageNodes().length) this.item = this.inside.pop()?.item ?? 0;
          this.item = clamp(this.item, this.items().length);
          if (!this.hasDetail() && this.focus === "detail") this.focus = "list";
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

  /** Follows the selected session or thread, and stops following the one before. */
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
      const stream =
        target.kind === "session"
          ? await this.client.session.watch({ id: target.id }, options)
          : target.kind === "thread"
            ? await this.client.thread.watch({ id: target.id }, options)
            : await this.client.page.watch({ path: target.id }, options);
      for await (const value of stream) {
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

  /** The selected session, thread or page. */
  private target(): Target | undefined {
    const section = this.board && sections(this.board)[this.section];
    if (!this.board || !section) return undefined;
    if (section.kind === "agent") {
      const session = sessionsOf(this.board, section.agent.name)[this.item];
      return session && { kind: "session", id: session.id };
    }
    if (section.kind === "channel") {
      const thread = threadsOf(this.board, section.channel.name)[this.item];
      return thread && { kind: "thread", id: address(thread) };
    }
    const page = this.selectedPage()?.page;
    return page && { kind: "page", id: page.path };
  }

  /** The followed stream, while it's still the selected one. */
  private current(): Followed | undefined {
    return same(this.target(), this.followed?.target) ? this.followed : undefined;
  }
}

function same(a: Target | undefined, b: Target | undefined): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}
