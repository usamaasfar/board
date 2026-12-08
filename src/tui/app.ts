import { type Component, type KeyId, matchesKey, type TUI, truncateToWidth } from "@earendil-works/pi-tui";
import type { Board, BoardClient, ConversationView, Session } from "../contract/index.ts";
import { type Column, renderFrame } from "./frame.ts";
import { SPINNER_INTERVAL_MS } from "./theme.ts";
import { type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import { sessionDetail, sessionList } from "./views/workers.ts";

type Focus = "sidebar" | "list";

/** A session whose transcript the App follows. */
interface Followed {
  id: string;
  view?: ConversationView;
  unavailable?: boolean;
  stop: AbortController;
}

/**
 * The whole screen. Follows the board, and the transcript of the selected session; owns what is selected and focused,
 * and turns keys into changes of both.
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
    this.followSelectedSession();
  }

  invalidate(): void {}

  private async followBoard(): Promise<void> {
    const { signal } = this.connection;
    try {
      for await (const board of await this.client.board(undefined, { signal })) {
        if (signal.aborted) return;
        this.board = board;
        this.followSelectedSession();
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

  /** Follows the transcript of the selected session, and stops following the one before. */
  private followSelectedSession(): void {
    const id = this.selectedSession()?.id;
    if (id === this.followed?.id) return;
    this.followed?.stop.abort();
    this.followed = id === undefined ? undefined : { id, stop: new AbortController() };
    if (this.followed) void this.followSession(this.followed);
  }

  private async followSession(followed: Followed): Promise<void> {
    const { id, stop } = followed;
    try {
      for await (const view of await this.client.session.watch({ id }, { signal: stop.signal })) {
        if (stop.signal.aborted) return;
        followed.view = view;
        this.tui.requestRender();
      }
    } catch {
      // Keep the board usable if only the transcript stream fails.
    }
    if (stop.signal.aborted) return;
    followed.unavailable = true;
    this.tui.requestRender();
  }

  private selectedSession(): Session | undefined {
    const section = this.board && sections(this.board)[this.section];
    return this.board && section?.kind === "worker" ? sessionsOf(this.board, section)[this.item] : undefined;
  }

  /** The list and detail columns for the selected sidebar entry. */
  private columnsFor(board: Board, section: Section): Column[] {
    const focused = this.focus === "list";
    if (section.kind === "status") {
      const tasks = tasksOf(board, section);
      return [taskList(tasks, this.item, focused), taskDetail(tasks[this.item])];
    }
    const sessions = sessionsOf(board, section);
    const followed = this.followed?.id === sessions[this.item]?.id ? this.followed : undefined;
    return [
      sessionList(sessions, new Set(board.busy), this.item, focused),
      sessionDetail(section.worker, followed?.view, followed?.unavailable),
    ];
  }

  private move(step: number): void {
    if (!this.board) return;
    if (this.focus === "sidebar") {
      this.section = clamp(this.section + step, sections(this.board).length);
      this.item = 0;
      return;
    }
    const section = sections(this.board)[this.section];
    if (!section) return;
    const count =
      section.kind === "status" ? tasksOf(this.board, section).length : sessionsOf(this.board, section).length;
    this.item = clamp(this.item + step, count);
  }
}

function tasksOf(board: Board, section: Extract<Section, { kind: "status" }>) {
  return board.tasks.filter((task) => task.status === section.status.name);
}

function sessionsOf(board: Board, section: Extract<Section, { kind: "worker" }>) {
  return board.sessions.filter((session) => session.worker === section.worker.name);
}

function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(index, length - 1));
}
