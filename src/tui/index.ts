import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { tilde } from "../config/paths.ts";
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
  // Ctrl+C arrives as a key in raw mode, but a closed terminal (SIGHUP) or `kill` (SIGTERM) would end the process
  // without the exit handler that leaves the alternate screen, so the terminal would keep mouse tracking on and its
  // cursor hidden. These quit the viewer the same way `q` does, with the signal's exit code.
  const signals: [NodeJS.Signals, number][] = [
    ["SIGHUP", 129],
    ["SIGTERM", 143],
  ];
  const unlisten = signals.map(([signal, code]) => {
    const handler = () => {
      process.exitCode = code;
      quit.resolve();
    };
    process.on(signal, handler);
    return () => process.off(signal, handler);
  });
  tui.start();
  try {
    app.start();
    await quit.promise;
  } finally {
    for (const remove of unlisten) remove();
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
        description: tilde(board.file),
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
