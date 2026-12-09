import { type Component, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Board, BoardClient, ConversationView, Message } from "../contract/index.ts";
import { address } from "../format.ts";
import { SPINNER_INTERVAL_MS } from "../theme.ts";
import { type Column, renderFrame } from "./frame.ts";
import { sessionDetail, sessionList } from "./views/agents.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import { threadDetail, threadList } from "./views/threads.ts";

type Focus = "sidebar" | "list";

/** What the detail column follows live: a session's transcript or a thread's messages. */
type Target = { kind: "session"; id: string } | { kind: "thread"; id: string };

interface Followed {
  target: Target;
  value?: ConversationView | Message[];
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The whole screen. Follows the board, and the transcript of the selected session or the messages of the selected
 * thread; owns what is selected and focused, and turns keys into changes of both.
 */
export class App implements Component {
  private board: Board | undefined;
  private focus: Focus = "sidebar";
  private section = 0;
  private item = 0;
  private followed: Followed | undefined;
  private readonly connection = new AbortController();
  private spinner?: ReturnType<typeof setInterval>;
  private disconnected = false;

  constructor(
    private readonly tui: TUI,
    private readonly client: BoardClient,
    private readonly quit: () => void,
  ) {}

  start(): void {
    void this.followBoard();
    this.spinner = setInterval(() => {
      if (!this.disconnected && this.board?.busy.length) this.tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.spinner);
    this.connection.abort();
    this.followed?.stop.abort();
  }

  render(width: number): string[] {
    if (this.disconnected) return [truncateToWidth("Disconnected from the board server. Press q to quit.", width)];
    if (!this.board) return [];
    const all = sections(this.board);
    const section = all[this.section];
    if (!section) return [];
    const sidebar = sidebarColumn(this.board, all, this.section, this.focus === "sidebar");
    return renderFrame([sidebar, ...this.columnsFor(this.board, section)], width, this.tui.terminal.rows);
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));

    if (is("q", "ctrl+c")) {
      this.quit();
      return;
    }
    if (this.disconnected) return;
    if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("right", "l", "enter")) this.focus = "list";
    else if (is("left", "h", "escape")) this.focus = "sidebar";
    else if (is("tab")) this.focus = this.focus === "sidebar" ? "list" : "sidebar";
    this.followSelected();
  }

  invalidate(): void {}

  private async followBoard(): Promise<void> {
    const { signal } = this.connection;
    try {
      for await (const board of await this.client.board(undefined, { signal })) {
        if (signal.aborted) return;
        this.board = board;
        this.followSelected();
        this.tui.requestRender();
      }
    } catch {
      // A failed stream is shown as disconnected, just like a closed stream.
    }
    if (signal.aborted) return;
    this.disconnected = true;
    this.followed?.stop.abort();
    this.tui.requestRender();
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
          : await this.client.thread.watch({ id: target.id }, options);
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

  /** The selected session or thread. */
  private target(): Target | undefined {
    const section = this.board && sections(this.board)[this.section];
    if (!this.board || !section) return undefined;
    if (section.kind === "agent") {
      const session = sessionsOf(this.board, section)[this.item];
      return session && { kind: "session", id: session.id };
    }
    if (section.kind === "channel") {
      const thread = threadsOf(this.board, section)[this.item];
      return thread && { kind: "thread", id: address(thread) };
    }
    return undefined;
  }

  /** The followed stream, while it's still the selected one. */
  private current(): Followed | undefined {
    return same(this.target(), this.followed?.target) ? this.followed : undefined;
  }

  /** The list and detail columns for the selected sidebar entry. */
  private columnsFor(board: Board, section: Section): Column[] {
    const focused = this.focus === "list";
    switch (section.kind) {
      case "status": {
        const tasks = tasksOf(board, section);
        return [taskList(tasks, this.item, focused), taskDetail(tasks[this.item])];
      }
      case "channel": {
        const threads = threadsOf(board, section);
        const followed = this.current();
        return [
          threadList(threads, this.item, focused),
          threadDetail(section.channel, followed?.value as Message[] | undefined, followed?.unavailable),
        ];
      }
      case "agent": {
        const sessions = sessionsOf(board, section);
        const followed = this.current();
        return [
          sessionList(sessions, new Set(board.busy), this.item, focused),
          sessionDetail(section.agent, followed?.value as ConversationView | undefined, followed?.unavailable),
        ];
      }
    }
  }

  private items(board: Board, section: Section) {
    switch (section.kind) {
      case "status":
        return tasksOf(board, section);
      case "channel":
        return threadsOf(board, section);
      case "agent":
        return sessionsOf(board, section);
    }
  }

  private move(step: number): void {
    if (!this.board) return;
    if (this.focus === "sidebar") {
      this.section = clamp(this.section + step, sections(this.board).length);
      this.item = 0;
      return;
    }
    const section = sections(this.board)[this.section];
    if (section) this.item = clamp(this.item + step, this.items(this.board, section).length);
  }
}

function tasksOf(board: Board, section: Extract<Section, { kind: "status" }>) {
  return board.tasks.filter((task) => task.status === section.status.name);
}

function threadsOf(board: Board, section: Extract<Section, { kind: "channel" }>) {
  return board.threads
    .filter((thread) => thread.channel === section.channel.name)
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
}

function sessionsOf(board: Board, section: Extract<Section, { kind: "agent" }>) {
  return board.sessions.filter((session) => session.agent === section.agent.name);
}

function same(a: Target | undefined, b: Target | undefined): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}

function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(index, length - 1));
}
