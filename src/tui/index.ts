import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { connect } from "../client.ts";
import { App } from "./app.ts";

/** Opens the TUI of the running board, until the user quits. */
export async function openTui(): Promise<void> {
  const tui = new TuiAltScreen(new ProcessTerminal());
  const quit = Promise.withResolvers<void>();
  const app = new App(tui, connect(), () => quit.resolve());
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
