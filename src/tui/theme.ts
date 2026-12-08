import { getTerminalColorMode, parseColor, styleText, type TextStyle } from "@earendil-works/pi-tui";
import type { TaskStatus } from "../contract/index.ts";

const mode = getTerminalColorMode();
const paint = (style: TextStyle) => (text: string) => styleText(text, style, mode);

/** Neutrals for everything; red, yellow and green only for errors, warnings and success. */
const palette = {
  white: parseColor("#ededed"),
  gray: parseColor("#a0a0a0"),
  dim: parseColor("#6b6b6b"),
  line: parseColor("#2e2e2e"),
  highlight: parseColor("#1f1f1f"),
  red: parseColor("#e5484d"),
  yellow: parseColor("#f5a524"),
  green: parseColor("#46a758"),
};

export const theme = {
  border: paint({ fg: palette.line }),
  text: paint({ fg: palette.gray }),
  strong: paint({ fg: palette.white, bold: true }),
  dim: paint({ fg: palette.dim }),
  highlight: paint({ bg: palette.highlight }),
  error: paint({ fg: palette.red }),
  warning: paint({ fg: palette.yellow }),
  success: paint({ fg: palette.green }),
};

/** Strong when `on`, plain text otherwise. */
export function emphasis(text: string, on: boolean): string {
  return on ? theme.strong(text) : theme.text(text);
}

const statusIcons: Record<Exclude<TaskStatus, "running">, string> = {
  open: theme.dim("○"),
  waiting: theme.warning("◌"),
  done: theme.success("✓"),
  failed: theme.error("✗"),
  cancelled: theme.dim("⊘"),
};

const SPINNER = ["◐", "◓", "◑", "◒"];
export const SPINNER_INTERVAL_MS = 150;

/** The icon for a task status. Running spins, driven by the clock, so every spinner stays in step. */
export function statusIcon(status: TaskStatus): string {
  if (status !== "running") return statusIcons[status];
  const frame = Math.floor(Date.now() / SPINNER_INTERVAL_MS) % SPINNER.length;
  return theme.strong(SPINNER[frame] ?? "◐");
}
