/** A list normally follows the keyboard selection; the wheel can move its viewport independently. */
export class ListViewport {
  private detached = false;
  private start = 0;
  private max = 0;

  follow(): void {
    this.detached = false;
  }

  wheel = (step: number): void => {
    const next = Math.max(0, Math.min(this.start + step, this.max));
    if (next === this.start) return;
    this.start = next;
    this.detached = true;
  };

  view(lines: string[], selected: number, rows: number): string[] {
    if (rows <= 0) return [];
    this.max = Math.max(0, lines.length - rows);
    const follow = Math.max(0, selected - rows + 1);
    this.start = Math.min(this.detached ? this.start : follow, this.max);
    return lines.slice(this.start, this.start + rows);
  }
}
