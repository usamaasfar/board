import { ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { mockBoard } from "./mock/board.ts";
import { App } from "./tui/app.ts";

const tui = new TuiAltScreen(new ProcessTerminal());
const app = new App(tui, mockBoard, () => {
  tui.stop({ preserveScreen: true });
  process.exit(0);
});

tui.setLayoutRoot(app);
tui.setFocus(app);
tui.start();
