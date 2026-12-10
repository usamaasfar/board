import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NativeWatch } from "@earendil-works/chord/watch";

/** A value kept in memory, which watches follow: now, then after every `set`. */
export class Live<T> {
  private readonly watches = new Set<NativeWatch<T>>();

  constructor(private current: T) {}

  get value(): T {
    return this.current;
  }

  set(value: T): void {
    this.current = value;
    for (const watch of this.watches) watch.advance(value, BACKGROUND_CONTEXT);
  }

  watch(): NativeWatch<T> {
    const watch = new NativeWatch(
      this.current,
      () => this.watches.delete(watch),
      () => {},
    );
    this.watches.add(watch);
    return watch;
  }
}
