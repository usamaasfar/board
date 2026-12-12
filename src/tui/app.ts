import { homedir } from "node:os";
import {
  type Component,
  type KeyId,
  matchesKey,
  type TUI,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Client, ConversationView } from "../contract.ts";
import { theme } from "../theme.ts";
import type { Snapshot } from "../types.ts";
import { invert, SPINNER_INTERVAL_MS } from "./style.ts";
import { type Row, rows, SECTIONS } from "./views.ts";

type Focus = "sections" | "list" | "detail";

/**
 * The whole screen, view only. Design: two halves; the left one is the sections (40%) and the list (60%), the right
 * one the selected room, session, task, page or agent in full.
 */
export class App implements Component {
  private ws: Snapshot | undefined;
  private focus: Focus = "list";
  private section = 0;
  private item = 0;
  /** Lines the detail is scrolled up from its end; transcripts follow their newest line at 0. */
  private scroll = 0;
  private followed: { id: number; view?: ConversationView; stop: AbortController } | undefined;
  private readonly connection = new AbortController();
  private ticker?: ReturnType<typeof setInterval>;
  private error: string | undefined;

  constructor(
    private readonly tui: TUI,
    private readonly client: Client,
    private readonly name: string,
    private readonly quit: () => void,
  ) {}

  start(): void {
    void this.watch();
    // Spinners turn only while something works.
    this.ticker = setInterval(() => this.ws?.busy.length && this.tui.requestRender(), SPINNER_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.ticker);
    this.connection.abort();
    this.followed?.stop.abort();
  }

  invalidate(): void {}

  render(width: number): string[] {
    const height = this.tui.terminal.rows;
    if (this.error) return [truncateToWidth(theme.red(this.error), width), theme.dim("q to quit")];
    const ws = this.ws;
    if (!ws) return [theme.dim("Opening…")];

    const list = this.rows();
    const row = list[this.item];
    const left = Math.floor(width / 2);
    const sectionsWidth = Math.floor(left * 0.4);
    const columns = [
      this.sectionLines(ws, height - 2),
      this.listLines(list, left - sectionsWidth - 3),
      this.detailLines(row, width - left - 2, height - 2),
    ];
    const widths = [sectionsWidth - 2, left - sectionsWidth - 3, width - left - 2];
    const title = ` ${theme.strong(ws.name)} ${theme.dim(`· ${ws.cwd.replace(homedir(), "~")}`)} `;
    const lines = [title];
    for (let i = 0; i < height - 2; i++)
      lines.push(columns.map((column, c) => pad(column[i] ?? "", widths[c] ?? 0)).join(theme.line(" │ ")));
    lines.push(theme.dim(" ↑↓ move · ←→ sections, list, detail · q quit"));
    return lines.map((line) => truncateToWidth(line, width, ""));
  }

  handleInput(data: string): void {
    const is = (...keys: KeyId[]) => keys.some((key) => matchesKey(data, key));
    if (is("q", "ctrl+c")) this.quit();
    else if (is("up", "k")) this.move(-1);
    else if (is("down", "j")) this.move(1);
    else if (is("right", "l", "enter", "tab")) this.focus = this.focus === "sections" ? "list" : "detail";
    else if (is("left", "h", "escape")) this.focus = this.focus === "detail" ? "list" : "sections";
    else return;
    this.follow();
    this.tui.requestRender();
  }

  private move(step: number): void {
    if (this.focus === "detail") this.scroll = Math.max(0, this.scroll - step * 3);
    else if (this.focus === "sections") {
      this.section = (this.section + step + SECTIONS.length) % SECTIONS.length;
      this.item = 0;
      this.scroll = 0;
    } else {
      this.item = Math.max(0, Math.min(this.rows().length - 1, this.item + step));
      this.scroll = 0;
    }
  }

  private rows(): Row[] {
    const section = SECTIONS[this.section];
    return this.ws && section ? rows(section, this.ws) : [];
  }

  /** Rooms, Tasks, Agents, Pages, with their counts; the sandboxes at the bottom. */
  private sectionLines(ws: Snapshot, height: number): string[] {
    const counts = [ws.rooms.length, ws.tasks.length, ws.sessions.length, ws.pages.length];
    const width = Math.floor(Math.floor(this.tui.terminal.columns / 2) * 0.4) - 2;
    const lines = SECTIONS.map((name, i) => {
      const line = `${i === this.section ? "›" : " "} ${theme.text(name)} ${theme.dim(String(counts[i]))}`;
      return i === this.section && this.focus === "sections" ? invert(line, width) : line;
    });
    const sandbox = theme.dim(`Sandbox ${ws.running.length}/${ws.sandboxes.length}`);
    return [...lines, ...Array<string>(Math.max(0, height - lines.length - 1)).fill(""), `  ${sandbox}`];
  }

  private listLines(list: Row[], width: number): string[] {
    if (!list.length) return [theme.dim("  Nothing yet.")];
    const height = this.tui.terminal.rows - 2;
    const start = Math.max(0, Math.min(this.item - height + 1, list.length - height));
    return list.slice(start, start + height).map((row, i) => {
      const selected = start + i === this.item;
      const line = `${selected ? "›" : " "} ${row.line(width - 2)}`;
      return selected && this.focus === "list" ? invert(line, width) : line;
    });
  }

  /** The selected row in full; the part past the head scrolls, following its end. */
  private detailLines(row: Row | undefined, width: number, height: number): string[] {
    if (!row) return [];
    const view = row.follow !== undefined && this.followed?.id === row.follow ? this.followed.view : undefined;
    const lines = row.detail(width, view);
    this.scroll = Math.min(this.scroll, Math.max(0, lines.length - height));
    const end = lines.length - this.scroll;
    return lines.length <= height ? lines : lines.slice(Math.max(0, end - height), end);
  }

  /** Follows the conversation of the selected row, if it has one. */
  private follow(): void {
    const id = this.rows()[this.item]?.follow;
    if (id === this.followed?.id) return;
    this.followed?.stop.abort();
    this.followed = undefined;
    if (id === undefined) return;
    const followed = { id, view: undefined as ConversationView | undefined, stop: new AbortController() };
    this.followed = followed;
    void (async () => {
      try {
        const stream = await this.client.conversation({ name: this.name, id }, { signal: followed.stop.signal });
        for await (const view of stream) {
          followed.view = view;
          this.tui.requestRender();
        }
      } catch {
        // Stopped following, or the conversation went away.
      }
    })();
  }

  private async watch(): Promise<void> {
    try {
      const stream = await this.client.watch({ name: this.name }, { signal: this.connection.signal });
      for await (const ws of stream) {
        this.ws = ws;
        this.item = Math.min(this.item, Math.max(0, this.rows().length - 1));
        this.follow();
        this.tui.requestRender();
      }
    } catch (error) {
      if (this.connection.signal.aborted) return;
      this.error = error instanceof Error ? error.message : String(error);
      this.tui.requestRender();
    }
  }
}

function pad(line: string, width: number): string {
  const cut = truncateToWidth(line, width, "…");
  return cut + " ".repeat(Math.max(0, width - visibleWidth(cut)));
}
