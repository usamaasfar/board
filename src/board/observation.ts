import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness, TaskGraph, WatchHandle } from "@earendil-works/pi-durable";

/** What says a value changed: a native watch, or an in-process subscription that returns how to stop it. */
type Source = WatchHandle<unknown> | ((changed: () => void) => () => void);

/**
 * `read()` now, then again after each change of `sources`, changes faster than they're read folded into one: what a
 * private stream follows. It ends when a watch closes or `signal` aborts, and releases every source when it ends, the
 * consumer's disconnect included.
 */
export async function* observe<T>(
  sources: Source[],
  read: () => T | Promise<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  let changed = false;
  let ended = false;
  let wake = () => {};
  const mark = () => {
    changed = true;
    wake();
  };
  const end = () => {
    ended = true;
    wake();
  };
  signal.addEventListener("abort", end, { once: true });
  if (signal.aborted) end();
  const stops: (() => unknown)[] = [];
  try {
    for (const source of sources) {
      if (typeof source === "function") stops.push(source(mark));
      else {
        stops.push(() => source.stop());
        source.start(async () => mark());
        void source.closed.then(end);
      }
    }
    while (!ended) {
      yield await read();
      while (!changed && !ended) await new Promise<void>((resolve) => (wake = resolve));
      changed = false;
    }
  } finally {
    signal.removeEventListener("abort", end);
    await Promise.all(stops.map((stop) => stop()));
  }
}

/** The Harness's live tasks now. */
export async function taskGraph(harness: Harness): Promise<TaskGraph> {
  const watch = await harness.watchTaskGraph(BACKGROUND_CONTEXT);
  await watch.stop();
  return watch.value;
}
