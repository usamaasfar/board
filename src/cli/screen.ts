import {
  type Component,
  hyperlink,
  Input,
  isKeyRelease,
  Key,
  matchesKey,
  ProcessTerminal,
  type SelectItem,
  SelectList,
  Text,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import { theme } from "../theme.ts";

const line = (text: string, detail?: string) => theme.text(text) + (detail ? `  ${theme.dim(detail)}` : "");

/** The user left with Esc or Ctrl+C. */
export const cancelled = new Error("Cancelled.");

const listTheme = {
  selectedPrefix: theme.strong,
  selectedText: theme.strong,
  description: theme.dim,
  scrollInfo: theme.dim,
  noMatch: theme.dim,
};

/**
 * A guided screen in the terminal's main screen, line by line like a log: steps with ✓ and ✗, and a question at the
 * bottom while one is open. Without a terminal it prints the lines and can't ask.
 */
export class Screen {
  readonly interactive = !!process.stdin.isTTY && !!process.stdout.isTTY;
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly tui = this.interactive ? new TuiMainScreen(new ProcessTerminal()) : undefined;

  constructor() {
    const cancel = () => this.controller.abort(cancelled);
    this.tui?.addInputListener((data) => {
      if (isKeyRelease(data)) return { consume: true };
      if (!matchesKey(data, Key.ctrl("c"))) return undefined;
      cancel();
      return { consume: true };
    });
    process.once("SIGINT", cancel);
    this.tui?.start();
  }

  private write(text: string): void {
    if (!this.tui) {
      console.log(Bun.stripANSI(text));
      return;
    }
    this.tui.addChild(new Text(text, 1, 0));
    this.tui.requestRender();
  }

  title(text: string, detail: string): void {
    this.write(`${theme.strong(text)}  ${theme.dim(detail)}`);
  }

  section(text: string): void {
    this.write(`\n${theme.strong(text)}`);
  }

  ok(text: string, detail?: string): void {
    this.write(`${theme.success("✓")} ${line(text, detail)}`);
  }

  fail(text: string, detail?: string): void {
    this.write(`${theme.error("✗")} ${line(text, detail)}`);
  }

  note(text: string): void {
    this.write(theme.dim(text));
  }

  /** A link to open, shown until `done` runs. */
  link(label: string, url: string): () => void {
    return this.show(new Text(`${hyperlink(theme.strong(label), url)}\n${theme.dim(url)}`, 3, 0));
  }

  /** The chosen item's value. */
  select(question: string, items: SelectItem[]): Promise<string> {
    const list = new SelectList(items, 8, listTheme);
    const answer = Promise.withResolvers<string>();
    list.onSelect = (item) => answer.resolve(item.value);
    list.onCancel = () => answer.reject(cancelled);
    return this.ask(question, "↑↓ choose · enter select · esc cancel", list, answer.promise);
  }

  /** What the user types; `secret` shows dots instead. Empty answers aren't accepted unless `optional`. */
  input(question: string, { secret = false, optional = false, signal = this.signal } = {}): Promise<string> {
    const input = new Input({ prompt: theme.strong("› ") });
    const answer = Promise.withResolvers<string>();
    input.onSubmit = (value) => (optional || value.trim() ? answer.resolve(value.trim()) : undefined);
    input.onEscape = () => answer.reject(cancelled);
    const field: Component = {
      render: (width) =>
        secret ? [`${theme.strong("› ")}${"•".repeat(Math.min(input.getValue().length, 32))}`] : input.render(width),
      handleInput: (data) => input.handleInput(data),
      invalidate: () => input.invalidate(),
    };
    return this.ask(question, "enter confirm · esc cancel", field, answer.promise, signal);
  }

  /** Shows `question` with `field` focused until `answer` settles or `signal` aborts. */
  private async ask<T>(
    question: string,
    hint: string,
    field: Component,
    answer: Promise<T>,
    signal = this.signal,
  ): Promise<T> {
    const tui = this.tui;
    if (!tui) throw new Error(`${question} Run this in a terminal to answer.`);
    signal.throwIfAborted();
    const parts = [new Text(theme.text(question), 3, 0), field, new Text(theme.dim(hint), 3, 0)];
    const hide = this.show(...parts);
    tui.setFocus(field);
    const aborted = Promise.withResolvers<never>();
    const abort = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([answer, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", abort);
      tui.setFocus(null);
      hide();
    }
  }

  private show(...components: Component[]): () => void {
    const tui = this.tui;
    if (!tui) return () => {};
    for (const component of components) tui.addChild(component);
    tui.requestRender();
    return () => {
      for (const component of components) tui.removeChild(component);
      tui.requestRender();
    };
  }

  async close(): Promise<void> {
    this.tui?.renderNow();
    this.tui?.stop();
  }
}
