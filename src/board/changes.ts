/**
 * Wakes a watcher after changes, folding those that come faster than it reads; ends when a source ends or `signal`
 * aborts.
 */
export class Changes {
  private changed = false;
  private ended = false;
  private wake = () => {};

  constructor(private readonly signal: AbortSignal) {
    signal.addEventListener("abort", () => this.wake(), { once: true });
  }

  mark(): void {
    this.changed = true;
    this.wake();
  }

  end(): void {
    this.ended = true;
    this.wake();
  }

  /** Waits for the next change: false once it ended. */
  async next(): Promise<boolean> {
    while (!this.changed && !this.ended && !this.signal.aborted)
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    this.changed = false;
    return !this.ended && !this.signal.aborted;
  }
}
