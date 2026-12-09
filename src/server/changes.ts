import type { NativeWatchHandle, WatchHandle } from "@earendil-works/chord/watch";

/**
 * Yields once now and once after each change of any of `watches`, until one ends or `signal` aborts; read their
 * `value` at each step. Changes that arrive faster than they are consumed collapse into one. Stops every watch at the
 * end.
 */
export async function* changes(
  watches: (WatchHandle<unknown> | NativeWatchHandle<unknown>)[],
  signal?: AbortSignal,
): AsyncGenerator<void> {
  let changed = false;
  let ended = false;
  let wake = () => {};
  const notify = () => wake();

  for (const watch of watches) {
    watch.start(async () => {
      changed = true;
      notify();
    });
    void watch.closed.then(() => {
      ended = true;
      notify();
    });
  }
  signal?.addEventListener("abort", notify);

  try {
    yield;
    while (!ended && !signal?.aborted) {
      if (!changed) await new Promise<void>((resolve) => (wake = resolve));
      if (!changed) continue;
      changed = false;
      yield;
    }
  } finally {
    signal?.removeEventListener("abort", notify);
    await Promise.all(watches.map((watch) => watch.stop()));
  }
}
