import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import type { Client } from "../contract.ts";
import { App } from "./app.ts";

/** Shows the workspace `name` until the user quits. */
export async function openTui(client: Client, name: string): Promise<void> {
  const tui = new TuiAltScreen(new ProcessTerminal());
  const quit = Promise.withResolvers<void>();
  const app = new App(tui, client, name, () => quit.resolve());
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
