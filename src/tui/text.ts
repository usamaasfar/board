import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** `left` with `right` at the end of the line; the left gives way when they don't both fit. */
export function spread(left: string, right: string, width: number): string {
  if (!right) return truncateToWidth(left, width, "…");
  const room = Math.max(0, width - visibleWidth(right) - 2);
  return truncateToWidth(`${truncateToWidth(left, room, "…", true)}  ${right}`, width);
}

/** How long ago, compactly: `now`, `5m`, `3h`, `2d`. */
export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** How long until `time`, in its largest unit: `in 13 days`, `in 5 hours`, `in 12 minutes`; `soon` once it's passed. */
export function until(time: number): string {
  const minutes = Math.round((time - Date.now()) / 60_000);
  if (minutes < 1) return "soon";
  const [n, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1440
        ? [Math.round(minutes / 60), "hour"]
        : [Math.round(minutes / 1440), "day"];
  return `in ${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** `45s`, `3m 12s`, `2h 5m`. */
export function duration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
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
