import { type Component, type KeyId, matchesKey, type TUI } from "@earendil-works/pi-tui";
import type { Board } from "../contract/index.ts";
import { type Column, renderFrame } from "./frame.ts";
import { SPINNER_INTERVAL_MS } from "./theme.ts";
import { activeSessions, type Section, sections, sidebarColumn } from "./views/sidebar.ts";
import { taskDetail, taskList } from "./views/tasks.ts";
import { threadDetail, threadList } from "./views/threads.ts";
import { sessionDetail, sessionList } from "./views/workers.ts";

type Focus = "sidebar" | "list";

/** The whole screen. Owns what is selected and focused, and turns keys into changes of both. */
export class App implements Component {
  private focus: Focus = "sidebar";
  private section = 0;
  private item = 0;

  constructor(
    private readonly tui: TUI,
    private readonly board: Board,
    private readonly quit: () => void,
  ) {
    setInterval(() => {
      if (board.tasks.some((task) => task.status === "running")) tui.requestRender();
    }, SPINNER_INTERVAL_MS);
  }

  render(width: number): string[] {
    const all = sections(this.board);
    const section = all[this.section];
    if (!section) return [];
    const sidebar = sidebarColumn(all, this.section, this.focus === "sidebar");
    return renderFrame([sidebar, ...this.columnsFor(section)], width, this.tui.terminal.rows);
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));

    if (is("q", "ctrl+c")) this.quit();
    else if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("right", "l", "enter")) this.focus = "list";
    else if (is("left", "h", "escape")) this.focus = "sidebar";
    else if (is("tab")) this.focus = this.focus === "sidebar" ? "list" : "sidebar";
  }

  invalidate(): void {}

  /** The list and detail columns for the selected sidebar entry. */
  private columnsFor(section: Section): Column[] {
    const focused = this.focus === "list";
    const { board } = this;

    switch (section.kind) {
      case "channel": {
        const threads = board.threads
          .filter((thread) => thread.channel === section.channel.name)
          .map((thread) => ({ thread, messages: board.messages.filter((message) => message.thread === thread.id) }));
        return [threadList(threads, this.item, focused), threadDetail(threads[this.item]?.messages ?? [])];
      }
      case "tasks": {
        const tasks = board.tasks.filter((task) => task.status === section.status);
        return [taskList(tasks, this.item, focused), taskDetail(tasks[this.item], board.tasks)];
      }
      case "worker": {
        const sessions = activeSessions(board, section.worker.name);
        const session = sessions[this.item];
        const task = board.tasks.find((task) => task.id === session?.task);
        return [sessionList(sessions, board.tasks, this.item, focused), sessionDetail(section.worker, session, task)];
      }
    }
  }

  private move(step: number): void {
    if (this.focus === "sidebar") {
      this.section = clamp(this.section + step, sections(this.board).length);
      this.item = 0;
    } else {
      this.item = clamp(this.item + step, this.itemCount());
    }
  }

  private itemCount(): number {
    const section = sections(this.board)[this.section];
    switch (section?.kind) {
      case "channel":
        return this.board.threads.filter((thread) => thread.channel === section.channel.name).length;
      case "tasks":
        return section.count;
      case "worker":
        return section.running;
      default:
        return 0;
    }
  }
}

function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(index, length - 1));
}
