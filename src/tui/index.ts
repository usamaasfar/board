import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { connect } from "../client.ts";
import { App } from "./app.ts";

/** Opens the TUI for the board server at `root`, until the user quits. */
export async function openTui(root: string): Promise<void> {
  const tui = new TuiAltScreen(new ProcessTerminal());
  const quit = Promise.withResolvers<void>();
  const app = new App(tui, connect(root), () => quit.resolve());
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
