import { Image, Sandbox } from "microsandbox";

/** Whether `image` is in microsandbox's cache. */
export function isPulled(image: string): Promise<boolean> {
  return Image.get(image).then(
    () => true,
    () => false,
  );
}

/**
 * Pulls `image` into microsandbox's cache by booting a throwaway sandbox from it, which also shows that sandboxes run
 * on this machine. Throws microsandbox's error when they don't.
 */
export async function pull(image: string): Promise<void> {
  const name = `board-pull-${process.pid}`;
  const sandbox = await Sandbox.builder(name).image(image).replace().create();
  await sandbox.stop();
  await Sandbox.remove(name);
}
