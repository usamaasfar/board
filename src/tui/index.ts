import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import type { Client } from "../contract.ts";
import { App } from "./app.ts";

/** Shows the workspace `workspace` until the user quits. */
export async function openTui(client: Client, workspace: string): Promise<void> {
  const tui = new TuiAltScreen(new ProcessTerminal());
  const quit = Promise.withResolvers<void>();
  const app = new App(tui, client, workspace, () => quit.resolve());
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
