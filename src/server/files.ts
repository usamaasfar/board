import { watch } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FileEntry, SandboxPath } from "../contract/index.ts";
import { BoardError } from "./errors.ts";
import { git } from "./git.ts";

/** Larger files are listed but not read. */
const MAX_TEXT_BYTES = 1024 * 1024;

/** Changes this close together are read once, as an agent's edits and git's writes come in bursts. */
const SETTLE_MS = 100;

/**
 * A folder or file of the repo in `root` (`src/auth`, `""` for the top), read on the host: the clone is mounted in the
 * VM, so this never starts it. Only the repo's files show, as git sees them: tracked and untracked, never ignored.
 */
async function readPath(root: string, path: string): Promise<SandboxPath> {
  const files = await repoFiles(root);
  if (files.includes(path)) return readText(join(root, path));
  const prefix = path ? `${path}/` : "";
  const below = files.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
  if (path && !below.length) throw new BoardError(`No file or folder "${path}" in this sandbox.`);

  const folders = new Map<string, number>();
  const names: string[] = [];
  for (const file of below) {
    const [name = "", ...rest] = file.split("/");
    if (rest.length) folders.set(name, (folders.get(name) ?? 0) + 1);
    else names.push(name);
  }
  const entries: FileEntry[] = [...folders].map(([name, count]) => ({ kind: "folder", name, files: count }));
  for (const name of names) {
    const info = await lstat(join(root, prefix, name));
    entries.push({ kind: "file", name, size: info.size, modifiedAt: info.mtimeMs });
  }
  return { kind: "folder", entries: entries.sort(byKindThenName) };
}

/** `readPath`, now and again whenever the repo's files change, until `signal` aborts. */
export async function* watchPath(root: string, path: string, signal?: AbortSignal): AsyncGenerator<SandboxPath> {
  let changed = Promise.withResolvers<void>();
  const wake = () => changed.resolve();
  // Git's own bookkeeping isn't a change to the files.
  const watcher = watch(root, { recursive: true }, (_, file) => {
    if (file !== ".git" && !file?.startsWith(".git/")) wake();
  });
  signal?.addEventListener("abort", wake);
  try {
    let last = "";
    while (!signal?.aborted) {
      const value = await readPath(root, path);
      const key = JSON.stringify(value);
      if (key !== last) {
        last = key;
        yield value;
      }
      await changed.promise;
      await Bun.sleep(SETTLE_MS);
      changed = Promise.withResolvers<void>();
    }
  } finally {
    signal?.removeEventListener("abort", wake);
    watcher.close();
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
