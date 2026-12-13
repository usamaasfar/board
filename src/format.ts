/** Times as people and agents write them, shared by the server, the CLI and the TUI. */

const UNIT = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** The time `age` ago (`30s`, `5m`, `2h`, `3d`, `2w`), in epoch ms. */
export function timeOf(age: string): number {
  const match = age.match(/^(\d+)([smhdw])$/);
  if (!match) throw new Error(`"${age}" isn't an age. Use 30s, 5m, 2h, 3d, 2w.`);
  return Date.now() - Number(match[1]) * UNIT[match[2] as keyof typeof UNIT];
}

/** How long ago, compactly: `now`, `5m`, `3h`, `2d`. */
export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
