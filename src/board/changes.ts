/** Who wants to know when something changed: the watches of the terminal's streams. */
export class Changes {
  private readonly listeners = new Set<() => void>();

  /** Calls `listener` after each change; returns how to stop. */
  watch(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    for (const listener of this.listeners) listener();
  }
}
