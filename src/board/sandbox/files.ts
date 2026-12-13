import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { Diff, FileChange, FileEntry, SandboxPath } from "../../shared/sandbox.ts";
import { commitOf, git } from "./git.ts";

/*
 * What a room's work looks like, for the overview and the TUI. A clone is the VM's: its files, paths, links and Git
 * configuration are what the VM made them, so the VM works out its changes (an observation) whenever its work may have
 * changed, and the host only reads files the observation lists, inside the clone, without following links. Work kept
 * on the room's branch in the repo is read with the repo's Git.
 */

/** Larger files are listed but not read. */
const MAX_TEXT_BYTES = 1024 * 1024;

/** The room's work as its VM last reported it: its changes against its base, its files, and each change's patch. */
export type Observation = { at: number; diff: Diff; files: string[]; patches: Record<string, string> };

/**
 * Run in the clone, in the VM, with the room's base and a separator: the files that aren't ignored against the base,
 * new ones included, through a throwaway index that only marks new files as intended. The clone stays as it is.
 */
export const OBSERVE = `set -e
index=$(mktemp)
trap 'rm -f "$index"' EXIT
cp .git/index "$index" 2>/dev/null || true
export GIT_INDEX_FILE="$index"
git add --all --intent-to-add
git diff --no-renames -z --numstat "$1"; printf '%s' "$2"
git diff --no-renames -z --name-status "$1"; printf '%s' "$2"
git ls-files -z --cached; printf '%s' "$2"
git -c core.quotePath=false diff --no-renames "$1"`;

/** An observation from the output of `OBSERVE`. */
export function observation(output: string, separator: string): Observation {
  const [numstat = "", status = "", listed = "", patch = ""] = output.split(separator);
  const diff = diffFrom(numstat, status);
  const patches: Record<string, string> = {};
  // Sections come in path order, one per changed file: `diff --git a/<path> b/<path>`, the path written twice.
  for (const section of patch.split(/^(?=diff --git )/m)) {
    const header = section.slice("diff --git ".length, section.indexOf("\n"));
    const path = header.slice(2, 2 + (header.length - 5) / 2);
    if (header === `a/${path} b/${path}`) patches[path] = section;
  }
  return { at: Date.now(), diff, files: listed.split("\0").filter(Boolean), patches };
}

/** The work on the room's `branch` in the repo against `base`; nothing when the repo has no such branch. */
export async function branchDiff(repo: string, branch: string, base: string): Promise<Diff | undefined> {
  const head = await commitOf(repo, `refs/heads/${branch}`);
  if (!head) return undefined;
  const run = (format: string) => git(repo, "diff", "--no-renames", "-z", format, base, head);
  const [numstat, status] = await Promise.all([run("--numstat"), run("--name-status")]);
  return diffFrom(numstat, status);
}

/** One file's changes on the room's `branch` in the repo; empty when it has none. */
export async function branchPatch(repo: string, branch: string, base: string, path: string): Promise<string> {
  const head = await commitOf(repo, `refs/heads/${branch}`);
  return head ? git(repo, "diff", "--no-renames", base, head, "--", path) : "";
}

/** A diff from `--numstat -z` (added, removed and path, tab-separated; `-` for binary) and `--name-status -z`. */
function diffFrom(numstat: string, status: string): Diff {
  const statuses = new Map<string, string>();
  const fields = status.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) statuses.set(fields[i + 1] ?? "", fields[i] ?? "");
  const files: FileChange[] = numstat
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [added = "", removed = "", path = ""] = line.split("\t");
      return { path, status: statuses.get(path) ?? "M", added: Number(added) || 0, removed: Number(removed) || 0 };
    });
  const sum = (key: "added" | "removed") => files.reduce((total, file) => total + file[key], 0);
  return { files, added: sum("added"), removed: sum("removed") };
}

/**
 * A folder or file of the clone at `root` (`src/auth`, `""` for the top), among the `files` its VM listed. A file is
 * read only inside the clone, through no link: one the VM made a link, or put behind one, isn't read.
 */
export async function readPath(root: string, files: string[], path: string): Promise<SandboxPath> {
  if (files.includes(path)) return readFile(root, path);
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
    const full = await inside(root, `${prefix}${name}`);
    const info = full && (await lstat(full).catch(() => undefined));
    if (info) entries.push({ kind: "file", name, size: info.size, modifiedAt: info.mtimeMs });
  }
  return { kind: "folder", entries: entries.sort(byKindThenName) };
}

async function readFile(root: string, path: string): Promise<SandboxPath> {
  const full = await inside(root, path);
  const info = full && (await lstat(full).catch(() => undefined));
  if (!full || !info) return { kind: "missing", reason: `${path} isn't in this sandbox now.` };
  const file = { kind: "file" as const, size: info.size };
  if (info.isSymbolicLink()) return { ...file, skipped: "link" };
  if (info.size > MAX_TEXT_BYTES) return { ...file, skipped: "large" };
  // No link is followed: the VM may have swapped one in since.
  const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
  if (!handle) return { ...file, skipped: "link" };
  try {
    const bytes = await handle.readFile();
    if (bytes.includes(0)) return { ...file, skipped: "binary" };
    return { ...file, text: new TextDecoder().decode(bytes) };
  } finally {
    await handle.close();
  }
}

/** `path` under `root`, when the folder it's in really is inside the clone: no `..`, no link out. */
async function inside(root: string, path: string): Promise<string | undefined> {
  if (path.split("/").some((part) => part === ".." || part === "")) return undefined;
  const [top, folder] = await Promise.all([realpath(root), realpath(dirname(join(root, path)))]).catch(() => []);
  return top && folder && (folder === top || folder.startsWith(top + sep))
    ? join(folder, path.split("/").at(-1) ?? "")
    : undefined;
}

/** Folders first, then files, each by name. */
function byKindThenName(a: FileEntry, b: FileEntry): number {
  return Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name);
}
