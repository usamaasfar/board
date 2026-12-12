import { homedir } from "node:os";
import { type Component, Editor, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Board, BoardClient, ConversationView, Session } from "../contract/index.ts";
import { type PageNode, pageNode, pagesUnder } from "../pages.ts";
import { theme } from "../theme.ts";
import { sessionState, sessionsOf, tasksOf } from "./data.ts";
import { allSessions, deskColumn, inbox, managerIn } from "./desk/view.ts";
import { type Column, renderFrame, type Scroll, scrollBy, scrollEnd, scrollTop } from "./frame.ts";
import { colorNames, SPINNER_INTERVAL_MS } from "./style.ts";
import { clamp, spread } from "./text.ts";
import { sessionDetail, sessionList } from "./views/agents.ts";
import { pageDetail, pageList } from "./views/pages.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import type { TranscriptOptions } from "./views/transcript.ts";

/** What the screen shows: the board, your sessions, or both side by side. */
export type Mode = "board" | "desk" | "both";

/** The sidebar, the middle list, or what's open from it. */
type Focus = "sidebar" | "list" | "detail";

/** What a column follows live: a session's transcript, or a page's text. */
type Target = { kind: "session" | "page"; id: string };

interface Followed {
  target: Target;
  value?: ConversationView | string;
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The board, to watch; your sessions with their managers, to work in; or both, the board on the left.
 * Follows the board, the selected session or page, and the open session's manager; turns keys into changes of what's
 * selected and focused, and into messages to managers.
 */
export class App implements Component {
  private board: Board | undefined;
  private focus: Focus = "list";
  private section = 0;
  private item = 0;
  /** In a page section: the pages `→` went into below the top-level one, and the row each was on, for `←`. */
  private inside: { path: string; item: number }[] = [];
  /** The detail's scrolling part. */
  private scroll: Scroll = scrollEnd();
  private readonly options: TranscriptOptions = { expanded: false, thinking: false };
  private followed: Followed | undefined;
  private readonly connection = new AbortController();
  private ticker?: ReturnType<typeof setInterval>;
  private disconnected = false;
  /** What the last message, new session or settle failed with, until the next key. */
  private notice = "";

  // Design: with both, keys go to your sessions on the right; ctrl+l moves them to the board on the left, view only.
  private desking: boolean;
  /** The open session's sandbox id. */
  private open?: string;
  /** Its manager's transcript. */
  private manager: Followed | undefined;
  private deskScroll: Scroll = scrollEnd();
  /** Moving through the inbox with ↑↓, until a session opens or you type. */
  private browsing = false;
  private selected = 0;
  private drafting = false;
  /** The first message of a session whose sandbox is being set up. */
  private starting?: string;
  private picking = false;
  private pick = 0;
  private readonly input: Editor;

  constructor(
    private readonly tui: TUI,
    private readonly client: BoardClient,
    private readonly quit: () => void,
    private readonly mode: Mode,
  ) {
    this.desking = mode !== "board";
    // Design: pi's own editor, so writing to a manager feels like writing to pi.
    this.input = new Editor(tui, {
      borderColor: theme.line,
      selectList: {
        selectedPrefix: theme.text,
        selectedText: theme.text,
        description: theme.dim,
        scrollInfo: theme.dim,
        noMatch: theme.dim,
      },
    });
    this.input.onSubmit = (text) => void this.send(text);
  }

  start(): void {
    void this.followBoard();
    // Spinners turn only while something is busy.
    this.ticker = setInterval(() => {
      if (!this.disconnected && (this.board?.busy.length || this.starting !== undefined)) this.tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.ticker);
    this.connection.abort();
    this.followed?.stop.abort();
    this.manager?.stop.abort();
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.disconnected)
      return [truncateToWidth("Disconnected from the board server. Reconnecting… (ctrl+c to quit)", width)];
    const board = this.board;
    if (!board) return [];
    const section = this.current();
    const sidebar = sidebarColumn(board, sections(board), this.section, !this.desking && this.focus === "sidebar");
    const desk = deskColumn({
      board,
      open: this.open,
      view: this.manager?.value as ConversationView | undefined,
      drafting: this.drafting,
      starting: this.starting,
      picking: this.picking,
      pick: this.pick,
      selected: this.browsing ? this.selected : undefined,
      editor: this.input,
      scroll: this.deskScroll,
      options: this.options,
    });
    const columns = this.layout(board, section, sidebar, desk, width);
    const frame = renderFrame(columns, width, this.tui.terminal.rows - 1, {
      title: "",
      status: "",
      dropFirst: this.mode === "board" && this.focus !== "sidebar",
    });
    const where = `${board.name} · ${board.cwd.replace(homedir(), "~")}`;
    const info = this.notice
      ? theme.red(this.notice)
      : theme.dim(`${where} · Tasks ${board.tasks.length} · Running ${board.busy.length}`);
    const keys = this.desking ? this.deskKeys() : section ? this.keys(section) : "";
    return [...frame, ` ${spread(info, keys, width - 2)}`].map((line) => truncateToWidth(line, width, ""));
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));
    if (is("ctrl+c")) {
      this.quit();
      return;
    }
    if (!this.board) return;
    this.notice = "";
    if (is("ctrl+l") && this.mode === "both") this.desking = !this.desking;
    else if (this.desking) this.deskInput(data, is);
    else {
      this.boardInput(is);
      this.followSelected();
    }
    this.tui.requestRender();
  }

  /**
   * The board alone: the sidebar, the list and what's open from it. Your sessions alone: the desk. Both: the board is
   * the left half, the sidebar then one column showing the list, or what's open from it; your sessions the right half.
   * Design: exactly 50/50.
   */
  private layout(board: Board, section: Section | undefined, sidebar: Column, desk: Column, width: number): Column[] {
    if (this.mode === "desk") return [desk];
    const [list, detail] = section ? this.columns(board, section) : [];
    if (this.mode === "board") return [sidebar, ...(list ? [list] : []), ...(detail ? [detail] : [])];
    const half = Math.floor((width - 1) / 2);
    const middle = this.focus === "detail" ? detail : list;
    return [sidebar, ...(middle ? [{ ...middle, width: Math.max(10, half - sidebar.width - 5) }] : []), desk];
  }

  // ── your sessions ──────────────────────────────────────────────────────────

  private deskInput(data: string, is: (...keys: KeyId[]) => boolean): void {
    const board = this.board;
    if (!board) return;
    const waiting = inbox(board, this.open);
    const typing = this.input.getText() !== "";
    if (is("ctrl+o")) {
      this.picking = !this.picking;
      this.pick = 0;
    } else if (this.picking) {
      const all = allSessions(board);
      if (is("up")) this.pick = Math.max(0, this.pick - 1);
      else if (is("down")) this.pick = clamp(this.pick + 1, all.length);
      else if (is("enter")) this.openSession(all[this.pick]?.id);
      else if (is("escape")) this.picking = false;
    } else if (is("ctrl+n")) {
      this.openSession(undefined);
      this.drafting = true;
    } else if (is("ctrl+e") && this.open) void this.settle(this.open);
    else if (is("pageUp", "shift+up", "pageDown", "shift+down")) {
      // A page is most of what the conversation shows: the screen less the inbox, the rules, the input and the keys.
      const page = Math.max(1, this.tui.terminal.rows - waiting.length - 8);
      const step = is("pageUp") ? -page : is("pageDown") ? page : is("shift+up") ? -1 : 1;
      scrollBy(this.deskScroll, step, true);
    } else if (!typing && is("up", "down") && waiting.length) {
      const step = is("up") ? -1 : 1;
      this.selected = this.browsing ? clamp(this.selected + step, waiting.length) : 0;
      this.browsing = true;
    } else if (!typing && this.browsing && is("enter")) this.openSession(waiting[this.selected]?.id);
    else if (is("escape")) this.openSession(undefined);
    else if (this.open || this.drafting) {
      this.browsing = false;
      this.input.handleInput(data);
    }
  }

  /** Opens a session on the right, following its manager; none closes it. */
  private openSession(id: string | undefined): void {
    this.browsing = false;
    this.picking = false;
    this.drafting = false;
    this.deskScroll = scrollEnd();
    this.open = id;
    this.followManager();
    this.markRead();
  }

  /** An answer of the open session's manager is read once it's on screen: it leaves the inbox for good. */
  private markRead(): void {
    if (this.open && this.board && this.open in this.board.waiting)
      void this.client.sandbox.read({ id: this.open }).catch(() => {});
  }

  /** Follows the open session's manager, once it has one, and stops following the one before. */
  private followManager(): void {
    const manager = this.board && this.open !== undefined ? managerIn(this.board, this.open) : undefined;
    const target: Target | undefined = manager && { kind: "session", id: manager.id };
    if (same(target, this.manager?.target)) return;
    this.manager?.stop.abort();
    this.manager = target && { target, stop: new AbortController() };
    if (this.manager) void this.follow(this.manager);
  }

  /** Your message: to the open session's manager, or the first of a new session. */
  private async send(text: string): Promise<void> {
    if (!text.trim() || this.starting !== undefined) return;
    this.input.setText("");
    try {
      if (this.open) await this.client.sandbox.send({ id: this.open, text });
      else if (this.drafting) {
        this.starting = text;
        this.drafting = false;
        const sandbox = await this.client.sandbox.create({ text });
        this.openSession(sandbox.id);
      }
    } catch (error) {
      this.notice = error instanceof Error ? error.message : String(error);
    } finally {
      this.starting = undefined;
      this.tui.requestRender();
    }
  }

  /** Settles a session: its sandbox goes, once its work is on its branch. */
  private async settle(id: string): Promise<void> {
    try {
      await this.client.sandbox.delete({ id });
      if (this.open === id) this.openSession(undefined);
    } catch (error) {
      this.notice = error instanceof Error ? error.message : String(error);
    }
    this.tui.requestRender();
  }

  private deskKeys(): string {
    const key = (k: string, label: string) => `${theme.muted(k)} ${theme.dim(label)}`;
    const keys = this.picking
      ? [key("↑↓", "Select"), key("⏎", "Open"), key("esc", "Close")]
      : [
          key("ctrl+o", "Sessions"),
          key("ctrl+n", "New"),
          ...(this.open ? [key("pgup pgdn", "Scroll"), key("ctrl+e", "Settle")] : []),
        ];
    return [...keys, ...(this.mode === "both" ? [key("ctrl+l", "Board")] : [])].join(theme.dim(" · "));
  }

  // ── the board ──────────────────────────────────────────────────────────────

  private boardInput(is: (...keys: KeyId[]) => boolean): void {
    const session = this.focus === "list" ? this.selectedTask()?.assignees[0] : undefined;

    if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("enter") && session) this.showSession(session);
    else if (is("right", "l", "enter")) this.forward();
    else if (is("left", "h", "escape")) this.back();
    else if (is("tab")) this.focus = this.nextFocus();
    else if (is("e")) this.options.expanded = !this.options.expanded;
    else if (is("t")) this.options.thinking = !this.options.thinking;
  }

  /** The list and detail columns for the selected sidebar entry. */
  private columns(board: Board, section: Section): Column[] {
    const listFocused = this.focus === "list";
    const focused = this.focus === "detail";
    const followed = this.live();
    switch (section.kind) {
      case "agent": {
        const sessions = sessionsOf(board, section.agent.name);
        const session = sessions[this.item];
        const state = (s: Session) => sessionState(board, s);
        const profile = this.focus === "sidebar" || !session;
        return [
          sessionList(
            sessions,
            state,
            (s) => board.sandboxes.find((sandbox) => sandbox.id === s.sandbox),
            this.item,
            listFocused,
          ),
          sessionDetail({
            agent: section.agent,
            sessions: { all: sessions.length, running: sessions.filter((s) => board.busy.includes(s.id)).length },
            profile,
            session,
            state: session && state(session),
            view: followed?.value as ConversationView | undefined,
            unavailable: Boolean(followed?.unavailable),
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
      case "page":
        return [
          pageList(this.pageNodes(), this.item, listFocused),
          pageDetail(this.selectedPage(), board.pages, followed?.value as string | undefined, this.scroll, focused),
        ];
    }
  }

  /** Only the keys that work where the focus is. */
  private keys(section: Section): string {
    const key = (k: string, label: string) => `${theme.muted(k)} ${theme.dim(label)}`;
    const keys: string[] = [];
    const toggles =
      section.kind === "agent" && this.target()
        ? [
            key("e", `${this.options.expanded ? "Collapse" : "Expand"} output`),
            key("t", `${this.options.thinking ? "Hide" : "Show"} thinking`),
          ]
        : [];
    if (this.focus === "sidebar") keys.push(key("↑↓", "Select"), key("→", "Open"));
    else if (this.focus === "list") {
      const page = section.kind === "page" ? this.pageNodes()[this.item] : undefined;
      keys.push(key("↑↓", "Select"));
      if (this.hasDetail()) keys.push(key("→", page?.below ? "Open" : "Read"));
      if (this.selectedTask()?.assignees.length) keys.push(key("⏎", "Open session"));
      keys.push(...toggles, key("←", this.inside.length ? "Up" : "Back"));
    } else keys.push(key("↑↓", "Scroll"), ...toggles, key("←", "Back"));
    return [...keys, ...(this.mode === "both" ? [key("ctrl+l", "Sessions")] : [])].join(theme.dim(" · "));
  }

  private move(step: number): void {
    if (this.focus === "detail") scrollBy(this.scroll, step, this.current()?.kind === "agent");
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

  /** `→`: from the sidebar to the list; from a row to what it opens. A page with pages under it goes down a level. */
  private forward(): void {
    if (this.focus === "sidebar") this.focus = "list";
    else if (this.focus !== "list") return;
    else if (this.pageNodes()[this.item]?.below) {
      this.inside.push({ path: this.pageNodes()[this.item]?.path ?? "", item: this.item });
      this.item = 0;
      this.resetDetail();
    } else if (this.hasDetail()) this.focus = "detail";
  }

  /** `←`: up a level of pages, else back a column. */
  private back(): void {
    if (this.focus === "detail") this.focus = "list";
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

  /** From a task to its assignee's session. */
  private showSession(id: string): void {
    const board = this.board;
    const session = board?.sessions.find((s) => s.id === id);
    if (!board || !session) return;
    this.section = sections(board).findIndex((s) => s.kind === "agent" && s.agent.name === session.agent);
    this.item = sessionsOf(board, session.agent).indexOf(session);
    this.inside = [];
    this.resetDetail();
  }

  /** Whether there's something to open: a session, task or page is selected. */
  private hasDetail(): boolean {
    return Boolean(this.selectedTask() || this.target());
  }

  /** A new selection starts at the top, or at the newest line for transcripts, which follow it until scrolled up. */
  private resetDetail(): void {
    this.scroll = this.current()?.kind === "agent" ? scrollEnd() : scrollTop();
  }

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
   * Design: landing on a top-level page selects its first page (with `›`), like sessions or tasks; showing the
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
        for await (const board of await this.client.board(undefined, { signal })) {
          // A settled session closes, wherever it was settled; one just made may not be on the board yet.
          const gone = (id: string) =>
            this.board?.sandboxes.some((sandbox) => sandbox.id === id) &&
            !board.sandboxes.some((sandbox) => sandbox.id === id);
          if (this.open && gone(this.open)) this.openSession(undefined);
          this.board = board;
          this.markRead();
          this.disconnected = false;
          colorNames(board);
          if (first) this.resetDetail();
          first = false;
          // Sections and items come and go (`board.yaml` changes on restart); keep the selection on ones that exist.
          this.section = clamp(this.section, sections(board).length);
          // A page the list was inside may be gone: go back up to one that still has pages.
          while (this.inside.length && !this.pageNodes().length) this.item = this.inside.pop()?.item ?? 0;
          this.item = clamp(this.item, this.items().length);
          this.selected = clamp(this.selected, inbox(board, this.open).length);
          if (!this.hasDetail() && this.focus !== "sidebar") this.focus = "list";
          this.followSelected();
          this.followManager();
          this.tui.requestRender();
        }
      } catch {
        // A failed stream is shown as disconnected, just like a closed stream.
      }
      if (signal.aborted) return;
      if (!this.disconnected) {
        this.disconnected = true;
        // Follow again once the board is back.
        for (const followed of [this.followed, this.manager]) followed?.stop.abort();
        this.followed = undefined;
        this.manager = undefined;
        this.tui.requestRender();
      }
      await Bun.sleep(1000);
    }
  }

  /** Follows the selected session or page, and stops following the one before. */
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
      const values =
        target.kind === "session"
          ? await this.client.session.watch({ id: target.id }, options)
          : await this.client.page.watch({ path: target.id }, options);
      for await (const value of values) {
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

  /** The selected session or page. */
  private target(): Target | undefined {
    const section = this.current();
    if (!this.board || !section) return undefined;
    switch (section.kind) {
      case "agent": {
        const session = sessionsOf(this.board, section.agent.name)[this.item];
        return session && { kind: "session", id: session.id };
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
