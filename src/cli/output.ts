/** The `--json` flag of commands that print something. */
export const json = { json: { type: "boolean", description: "Print JSON" } } as const;

export function print(value: unknown, text: string, asJson = false): void {
  console.log(asJson ? JSON.stringify(value, null, 2) : text);
}

/** `a b,c`: `[a, b, c]`. */
export function names(values: string[]): string[] {
  return values
    .flatMap((value) => value.split(","))
    .map((name) => name.trim())
    .filter(Boolean);
}

/** The argument, or stdin when it's `-`. */
export async function textOf(value: string): Promise<string> {
  return value === "-" ? (await Bun.stdin.text()).trim() : value;
}

/** A duration in ms (`30s`, `15m`, `2h`, `3d`, `2w`), or undefined when `value` isn't one. */
function msOf(value: string): number | undefined {
  const match = value.match(/^(\d+)([smhdw])$/);
  return match ? Number(match[1]) * UNIT[match[2] as keyof typeof UNIT] : undefined;
}

const UNIT = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** A duration as `--wait` and `--timeout` take it, in ms: `30s`, `15m`, `2h`. Exits on anything else. */
export function durationOf(value: string): number {
  const ms = msOf(value);
  if (ms === undefined) {
    console.error(`"${value}" isn't a duration. Use 30s, 15m, 2h.`);
    process.exit(1);
  }
  return ms;
}

/**
 * A time as `--after` and `--before` take it, in epoch ms: a duration back from now (`30m`, `2h`, `3d`, `2w`) or a
 * local date (`2026-12-01`, `2026-12-01T14:00`). Exits on anything else.
 */
export function timeOf(value: string): number {
  const ago = msOf(value);
  if (ago !== undefined) return Date.now() - ago;
  // A date alone is local midnight; `Date` would read it as UTC.
  const time = new Date(/^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00` : value).getTime();
  if (Number.isNaN(time)) {
    console.error(`"${value}" isn't a time. Use 30m, 2h, 3d, 2w, or a date: 2026-12-01, 2026-12-01T14:00.`);
    process.exit(1);
  }
  return time;
}

/** The `--limit` and `--page` flags of lists. */
export const paging = {
  limit: { type: "string", description: "How many a page (default 30)" },
  page: { type: "string", description: "Which page: 2 is the 30 before the first" },
} as const;

/** The page of `items` the flags ask for, and the line that says what's left. */
export function pageOf<T>(items: T[], args: { limit?: string; page?: string }): { items: T[]; more: string } {
  const limit = Number(args.limit ?? 30);
  const page = Number(args.page ?? 1);
  const start = (page - 1) * limit;
  const shown = items.slice(start, start + limit);
  const left = items.length - start - shown.length;
  const more = left > 0 ? `${shown.length} of ${items.length} · --page ${page + 1}` : "";
  return { items: shown, more };
}
