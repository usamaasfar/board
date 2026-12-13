import { homedir } from "node:os";
import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { App } from "./app.ts";
import type { Board } from "./connection.ts";
import { cancelled, Screen } from "./screen.ts";

/** Shows the Board until the user quits. Quitting stops watching; the Board keeps working. */
export async function openTui(board: Board): Promise<void> {
  const tui = new TuiAltScreen(new ProcessTerminal());
  const quit = Promise.withResolvers<void>();
  const app = new App(tui, board, () => quit.resolve());
  tui.setLayoutRoot(app);
  tui.setFocus(app);
  tui.start();
  try {
    app.start();
    await quit.promise;
  } finally {
    app.stop();
    tui.stop({ preserveScreen: true });
  }
}

/** Asks which of the running Boards to watch, by name and repository; undefined when the user cancels. */
export async function pickBoard<T extends Board & { file: string }>(boards: T[]): Promise<T | undefined> {
  const screen = new Screen();
  try {
    const name = await screen.select(
      "Watch",
      boards.map((board) => ({
        value: board.name,
        label: board.name,
        description: board.file.replace(homedir(), "~"),
      })),
    );
    return boards.find((board) => board.name === name);
  } catch (error) {
    if (error !== cancelled) throw error;
    return undefined;
  } finally {
    await screen.close();
  }
}
