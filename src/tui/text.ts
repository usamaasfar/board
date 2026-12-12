import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { theme } from "../theme.ts";

/** `left` with `right` at the end of the line; the left gives way when they don't both fit. */
export function spread(left: string, right: string, width: number): string {
  if (!right) return truncateToWidth(left, width, "…");
  const room = Math.max(0, width - visibleWidth(right) - 2);
  return truncateToWidth(`${truncateToWidth(left, room, "…", true)}  ${right}`, width);
}

/** `text` then `suffix`; the text gives way when they don't both fit. */
export function fit(text: string, suffix: string, width: number): string {
  const room = Math.max(0, width - visibleWidth(suffix));
  return truncateToWidth(truncateToWidth(text, room, "…") + suffix, width, "…");
}

/** A dim label and a value, for detail views: `model     anthropic/claude-opus-5-5`. */
export function field(label: string, value: string): string {
  return theme.dim(label.padEnd(10)) + value;
}

/** Elapsed time in its two largest units: `45s`, `4m 12s`. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** How long ago, compactly: `now`, `5m`, `3h`, `2d`. */
export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** The time of day: `14:02`. */
export function clock(time: number): string {
  return new Date(time).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** `Today`, or the day: `Mon, Dec 7`. */
export function dayLabel(time: number): string {
  if (sameDay(time, Date.now())) return "Today";
  return new Date(time).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(index, length - 1));
}
