import { existsSync, watch } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FileEntry, SandboxPath } from "../../types.ts";
import { git } from "./git.ts";

/** Larger files are listed but not read. */
const MAX_TEXT_BYTES = 1024 * 1024;

/** Changes this close together are read once: an agent's edits and git's writes come in bursts. */
const SETTLE_MS = 100;

/** How often a missing clone is looked for again. */
const MISSING_MS = 2000;

/**
 * A folder or file of the repo in the clone `root` (`src/auth`, `""` for the top), read on the host: the clone is
 * mounted in the VM, so this never starts it, and git only lists. Only the repo's files show, as git sees them: tracked
 * and untracked, never ignored. A path is only ever one git listed, so nothing outside the clone can be read.
 */
async function readPath(root: string, path: string): Promise<SandboxPath> {
  if (!existsSync(root)) return { kind: "missing", reason: "This room has no sandbox now: its clone was removed." };
  const files = await repoFiles(root);
  if (files.includes(path)) return readText(join(root, path));
  const prefix = path ? `${path}/` : "";
  const below = files.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
  if (path && !below.length) return { kind: "missing", reason: `No file or folder "${path}" in this sandbox.` };

  const folders = new Map<string, number>();
  const names: string[] = [];
  for (const file of below) {
    const [name = "", ...rest] = file.split("/");
    if (rest.length) folders.set(name, (folders.get(name) ?? 0) + 1);
    else names.push(name);
  }
  const entries: FileEntry[] = [...folders].map(([name, count]) => ({ kind: "folder", name, files: count }));
  for (const name of names) {
    const info = await lstat(join(root, prefix, name)).catch(() => undefined);
    if (info) entries.push({ kind: "file", name, size: info.size, modifiedAt: info.mtimeMs });
  }
  return { kind: "folder", entries: entries.sort(byKindThenName) };
}

/** `readPath`, now and again whenever the clone's files change, until `signal` aborts. */
export async function* watchPath(root: string, path: string, signal: AbortSignal): AsyncGenerator<SandboxPath> {
  let changed = Promise.withResolvers<void>();
  const wake = () => changed.resolve();
  signal.addEventListener("abort", wake);
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    let last = "";
    while (!signal.aborted) {
      // Git's own bookkeeping isn't a change to the files.
      if (!watcher && existsSync(root))
        watcher = watch(root, { recursive: true }, (_, file) => {
          if (file !== ".git" && !file?.startsWith(".git/")) wake();
        });
      const value = await readPath(root, path);
      const key = JSON.stringify(value);
      if (key !== last) {
        last = key;
        yield value;
      }
      const timer = watcher ? undefined : setTimeout(wake, MISSING_MS);
      await changed.promise;
      clearTimeout(timer);
      await Bun.sleep(SETTLE_MS);
      changed = Promise.withResolvers<void>();
      if (watcher && !existsSync(root)) {
        watcher.close();
        watcher = undefined;
      }
    }
  } finally {
    signal.removeEventListener("abort", wake);
    watcher?.close();
  }
}

/** Paths of the repo's files under `root`, as they are on disk: tracked and untracked, not ignored, not deleted. */
async function repoFiles(root: string): Promise<string[]> {
  const list = async (...args: string[]) => (await git(root, "ls-files", "-z", ...args)).split("\0").filter(Boolean);
  const [present, deleted] = await Promise.all([list("--cached", "--others", "--exclude-standard"), list("--deleted")]);
  const gone = new Set(deleted);
  return [...new Set(present)].filter((file) => !gone.has(file));
}

async function readText(path: string): Promise<SandboxPath> {
  const info = await lstat(path);
  const file = { kind: "file" as const, size: info.size };
  if (info.isSymbolicLink()) return { ...file, skipped: "link" };
  if (info.size > MAX_TEXT_BYTES) return { ...file, skipped: "large" };
  const bytes = await readFile(path);
  if (bytes.includes(0)) return { ...file, skipped: "binary" };
  return { ...file, text: new TextDecoder().decode(bytes) };
}

/** Folders first, then files, each by name. */
function byKindThenName(a: FileEntry, b: FileEntry): number {
  return Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name);
}
