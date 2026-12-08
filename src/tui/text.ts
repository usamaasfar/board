import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "./theme.ts";

/** A line of `width` columns with `left` at its start and `right` at its end. */
export function spread(left: string, right: string, width: number): string {
  const gap = width - visibleWidth(left) - visibleWidth(right);
  return left + " ".repeat(Math.max(1, gap)) + right;
}

/** Fills a line to `width` on the soft selection background. */
export function highlight(line: string, width: number): string {
  return theme.highlight(truncateToWidth(line, width, "…", true));
}

/** A dim label followed by a value, for detail views: `session   frontender·1`. */
export function field(label: string, value: string): string {
  return theme.dim(label.padEnd(10)) + value;
}

/** How long ago `time` (epoch ms) was, compactly: `now`, `5m`, `3h`, `2d`. */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** A 24-hour clock time, `14:05`. */
export function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}
