import { randomUUID } from "node:crypto";
import type { Diff, FileChange, FileEntry, SandboxPath } from "../../shared/sandbox.ts";

/*
 * Direct inspection of a room's clone, run as shell commands inside its VM. The host never reads the clone's files or
 * runs Git in it: each open or refresh asks the VM for a fresh listing, file, diff or patch. The clone keeps its own
 * index; the scripts use a throwaway copy to include untracked files as intended additions without changing it.
 */

/** Larger text files are listed but not read. */
export const MAX_TEXT_BYTES = 1024 * 1024;

/** Largest image `sandbox_read` returns, and largest file a room send may carry. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_SEND_BYTES = 2 * 1024 * 1024;
export const MAX_SEND_FILES = 8;

/** The room-owned directory inside the room's VM, outside the checkout at `/work`. */
const FILE_AREA = "/var/lib/board";

/** The file area refuses more placements once it already holds this many MiB. */
const FILE_AREA_LIMIT_MB = 256;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

/** A path's image extension when it names one of the supported image types, lowercase. */
export function imageExtension(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const extension = name.slice(dot + 1).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension) ? extension : undefined;
}

/** Markers around a script's output, so trimming its output can't drop content. */
export type Frame = { begin: string; end: string; separator: string };

export const frame = (): Frame => ({
  begin: `@@board-begin-${randomUUID()}@@`,
  end: `@@board-end-${randomUUID()}@@`,
  separator: `@@board-sep-${randomUUID()}@@`,
});

/** A value as one shell word. */
export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** The output between the frame's markers. */
function framed(output: string, { begin, end }: Frame): string {
  const start = output.indexOf(begin);
  const finish = output.lastIndexOf(end);
  if (start < 0 || finish < start) throw new Error("Unexpected output from the room's sandbox.");
  return output.slice(start + begin.length, finish);
}

/** Whether a path from the UI or MCP is a relative path inside the clone. */
export function inspectablePath(path: string): boolean {
  return (
    path === "" ||
    (!path.includes("\0") && path.split("/").every((part) => part !== "" && part !== "." && part !== ".."))
  );
}

/** A path `room_send` or `sandbox_read` may address: absolute, under one of the two allowed roots. */
export type FileAddress = { root: typeof FILE_AREA | "/work"; relative: string };

const CONTROL_CHAR = (char: string) => {
  const code = char.charCodeAt(0);
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
};

/** Whether a value contains a NUL or other control character. */
export const hasControl = (value: string): boolean => [...value].some(CONTROL_CHAR);

/** Absolute paths under `/work/` or the room's file area only; control characters and dot segments are refused. */
export function addressablePath(path: string): FileAddress {
  if (hasControl(path)) throw new Error(`Path ${JSON.stringify(path)} contains a control character.`);
  const root = path.startsWith(`${FILE_AREA}/`) ? FILE_AREA : path.startsWith("/work/") ? "/work" : undefined;
  if (!root) throw new Error(`Path ${JSON.stringify(path)} must be absolute under /work/ or ${FILE_AREA}/.`);
  const relative = path.slice(root.length + 1);
  if (!relative || relative.split("/").some((part) => part === "" || part === "." || part === ".."))
    throw new Error(`Path ${JSON.stringify(path)} must name a file under /work/ or ${FILE_AREA}/.`);
  return { root, relative };
}

/**
 * One file's in-VM probe: its kind, size and canonical path, resolving the containing directory and refusing anything
 * whose canonical path leaves the root. With `readText`, a regular file within MAX_TEXT_BYTES also carries its text.
 */
export const probeScript = (root: string, relative: string, output: Frame, readText: boolean): string => `set -e
set -- ${quote(root)} ${quote(relative)} ${quote(output.begin)} ${quote(output.separator)} ${quote(output.end)}
printf '%s' "$3"
if ! cd -- "$1" 2>/dev/null; then
  printf '%s' "missing"
else
  root=$(pwd -P)
  if [ "$root" != "$1" ]; then
    printf '%s' "outside"
  else
    relative=$2
    case "$relative" in
      */*) dir=\${relative%/*} ;;
      *) dir=. ;;
    esac
    base=\${relative##*/}
    if ! canon=$(CDPATH= cd -- "./$dir" 2>/dev/null && pwd -P); then
      printf '%s' "missing"
    else
      case "$canon" in
        "$root"|"$root"/*) inside=1 ;;
        *) inside=0 ;;
      esac
      if [ "$inside" != 1 ]; then
        printf '%s' "outside"
      else
        full="$canon/$base"
        if [ -L "$full" ]; then
          printf '%s' "link"
        elif [ -d "$full" ]; then
          printf '%s' "directory"
        elif [ ! -f "$full" ]; then
          printf '%s' "missing"
        else
          size=$(LC_ALL=C wc -c < "$full")
          size=\${size##* }
          if [ ${readText ? 1 : 0} = 1 ] && [ "$size" -gt ${MAX_TEXT_BYTES} ]; then
            printf '%s' "large"; printf '%s' "$4"; printf '%s' "$size"; printf '%s' "$4"; printf '%s' "$full"
          else
            printf '%s' "file"; printf '%s' "$4"; printf '%s' "$size"; printf '%s' "$4"; printf '%s' "$full"
            ${readText ? `printf '%s' "$4"; cat -- "$full"` : ""}
          fi
        fi
      fi
    fi
  fi
fi
printf '%s' "$5"`;

/** One probed path: what it is, its size and canonical path, and its text when a text read asked for it. */
export type Probe =
  | { kind: "missing" }
  | { kind: "directory" }
  | { kind: "link" }
  | { kind: "outside" }
  | { kind: "large"; size: number; canonical: string }
  | { kind: "file"; size: number; canonical: string; text?: string };

export function probeOutput(output: string, frame: Frame): Probe {
  const parts = framed(output, frame).split(frame.separator);
  const status = parts[0] ?? "";
  if (status === "missing") return { kind: "missing" };
  if (status === "directory") return { kind: "directory" };
  if (status === "link") return { kind: "link" };
  if (status === "outside") return { kind: "outside" };
  const size = Number(parts[1] ?? 0) || 0;
  const canonical = parts[2];
  if (!canonical) throw new Error("Unexpected output from the room's sandbox.");
  if (status === "large") return { kind: "large", size, canonical };
  if (status !== "file") throw new Error("Unexpected output from the room's sandbox.");
  if (parts.length > 3) return { kind: "file", size, canonical, text: parts.slice(3).join(frame.separator) };
  return { kind: "file", size, canonical };
}

/** One uploaded file to place: its VM staging path, its bare name, and the name split for collision suffixes. */
export type Placement = { staging: string; filename: string; stem: string; ext: string };

/** Splits a bare filename at its last dot for `name-2.ext` collision names; dot-leading names are refused earlier. */
export function splitFilename(filename: string): { stem: string; ext: string } {
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? { stem: filename.slice(0, dot), ext: filename.slice(dot) } : { stem: filename, ext: "" };
}

/**
 * Places uploaded files in the room's file area: resolves the area canonically and refuses unless it is the
 * room-owned `/var/lib/board` outside `/work`, enforces the area cap, claims the first free name with noclobber and
 * moves each file into it. Staging is removed on exit; final paths are printed between the frame markers.
 */
export const placeScript = (files: readonly Placement[], output: Frame): string => `set -e
cleanup() { rm -f -- ${files.map(({ staging }) => quote(staging)).join(" ") || "''"}; }
trap cleanup EXIT
printf '%s' ${quote(output.begin)}
mkdir -p -- ${quote(FILE_AREA)}
area=$(CDPATH= cd -- ${quote(FILE_AREA)} && pwd -P)
if [ "$area" != ${quote(FILE_AREA)} ]; then
  printf '%s\\n' ${quote(`The room's file area ${FILE_AREA} is not the room-owned directory; refusing to place files.`)} >&2
  exit 1
fi
used=$(du -sm -- "$area" | cut -f1)
case "$used" in ''|*[!0-9]*) used=0 ;; esac
if [ "$used" -ge ${FILE_AREA_LIMIT_MB} ]; then
  printf '%s\\n' "The room's file area already holds $used MB of its ${FILE_AREA_LIMIT_MB} MB limit; remove files before sending more." >&2
  exit 1
fi
${files
  .map(
    ({ staging, filename, stem, ext }) => `n=1
while :; do
  if [ "$n" = 1 ]; then candidate=${quote(filename)}; else candidate=${quote(`${stem}-`)}"$n"${quote(ext)}; fi
  if ( set -C; : > "$area/$candidate" ) 2>/dev/null; then dest="$area/$candidate"; break; fi
  if [ -e "$area/$candidate" ] || [ -L "$area/$candidate" ]; then n=$((n + 1)); continue; fi
  printf '%s\\n' ${quote("Could not create a file in the room's file area.")} >&2
  exit 1
done
if ! mv -f -- ${quote(staging)} "$dest"; then
  rm -f -- "$dest"
  exit 1
fi
printf '%s' "$dest"; printf '%s' ${quote(output.separator)}`,
  )
  .join("\n")}
printf '%s' ${quote(output.end)}`;

/** The final paths the placement script printed, in the order its files were given. */
export function placeOutput(output: string, frame: Frame): string[] {
  return framed(output, frame).split(frame.separator).filter(Boolean);
}

/** Lists the non-ignored files at or below `path`, relative to the clone's root. */
export const listScript = (path: string, output: Frame): string => `set -e
cd /work
set -- ${quote(path)} ${quote(output.begin)} ${quote(output.end)}
index=$(mktemp)
trap 'rm -f "$index"' EXIT
cp .git/index "$index" 2>/dev/null || true
export GIT_INDEX_FILE="$index"
git add --all --intent-to-add
printf '%s' "$2"
if [ -n "$1" ]; then
  git --literal-pathspecs ls-files -z --cached -- "$1"
else
  git ls-files -z --cached
fi
printf '%s' "$3"`;

export function listOutput(output: string, frame: Frame): string[] {
  return framed(output, frame).split("\0").filter(Boolean);
}

/** Reads one listed file from the clone, through no link, with its size and modification time. */
export const readScript = (path: string, output: Frame): string => `set -e
cd /work
set -- ${quote(path)} ${quote(output.begin)} ${quote(output.end)} ${quote(output.separator)}
root=$(pwd -P)
relative=$1
case "$relative" in
  */*) dir=\${relative%/*} ;;
  *) dir=. ;;
esac
base=\${relative##*/}
printf '%s' "$2"
if ! canon=$(CDPATH= cd "./$dir" 2>/dev/null && pwd -P); then
  printf '%s' "missing"
else
  case "$canon" in
    "$root"|"$root"/*) inside=1 ;;
    *) inside=0 ;;
  esac
  full="$canon/$base"
  if [ "$inside" != 1 ]; then
    printf '%s' "missing"
  elif [ -L "$full" ]; then
    meta=$(stat -c '%s %Y' -- "$full" 2>/dev/null || printf '0 0')
    size=\${meta%% *}; mtime=\${meta##* }
    printf '%s' "link"; printf '%s' "$4"; printf '%s' "$size"; printf '%s' "$4"; printf '%s' "$mtime"
  elif [ ! -f "$full" ]; then
    printf '%s' "missing"
  else
    meta=$(stat -c '%s %Y' -- "$full" 2>/dev/null || printf '0 0')
    size=\${meta%% *}; mtime=\${meta##* }
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    case "$mtime" in ''|*[!0-9]*) mtime=0 ;; esac
    if [ "$size" -gt ${MAX_TEXT_BYTES} ]; then
      printf '%s' "large"; printf '%s' "$4"; printf '%s' "$size"; printf '%s' "$4"; printf '%s' "$mtime"
    else
      printf '%s' "file"; printf '%s' "$4"; printf '%s' "$size"; printf '%s' "$4"; printf '%s' "$mtime"; printf '%s' "$4"
      cat -- "$full"
    fi
  fi
fi
printf '%s' "$3"`;

export function readOutput(output: string, frame: Frame, path: string): SandboxPath {
  const parts = framed(output, frame).split(frame.separator);
  const status = parts[0] ?? "";
  if (status === "missing") return { kind: "missing", reason: `${path} isn't in this sandbox now.` };
  const size = Number(parts[1] ?? 0) || 0;
  if (status === "link") return { kind: "file", size, skipped: "link" };
  if (status === "large") return { kind: "file", size, skipped: "large" };
  if (status !== "file") throw new Error("Unexpected output from the room's sandbox.");
  const text = parts.slice(3).join(frame.separator);
  if (text.includes("\0")) return { kind: "file", size, skipped: "binary" };
  return { kind: "file", size, text };
}

export type FileStat = { size: number; modifiedAt: number };

/** Reads the size and modification time of listed files of a folder, inside the clone and without following links. */
export const statScript = (paths: string[], output: Frame): string => `set -e
cd /work
root=$(pwd -P)
printf '%s' ${quote(output.begin)}
emit() {
  relative=$1
  case "$relative" in
    */*) dir=\${relative%/*} ;;
    *) dir=. ;;
  esac
  base=\${relative##*/}
  canon=$(CDPATH= cd "./$dir" 2>/dev/null && pwd -P) || return 0
  case "$canon" in
    "$root"|"$root"/*) ;;
    *) return 0 ;;
  esac
  full="$canon/$base"
  if [ ! -e "$full" ] && [ ! -L "$full" ]; then return 0; fi
  meta=$(stat -c '%s %Y' -- "$full" 2>/dev/null || printf '0 0')
  size=\${meta%% *}; mtime=\${meta##* }
  case "$size" in ''|*[!0-9]*) size=0 ;; esac
  case "$mtime" in ''|*[!0-9]*) mtime=0 ;; esac
  printf '%s\\0%s\\0%s\\0' "$relative" "$size" "$mtime"
}
${paths.map((path) => `emit ${quote(path)}`).join("\n")}
printf '%s' ${quote(output.end)}`;

export function statOutput(output: string, frame: Frame): Map<string, FileStat> {
  const fields = framed(output, frame).split("\0");
  const stats = new Map<string, FileStat>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const path = fields[i];
    if (!path) continue;
    stats.set(path, { size: Number(fields[i + 1]) || 0, modifiedAt: (Number(fields[i + 2]) || 0) * 1000 });
  }
  return stats;
}

/** A room's uncommitted and committed work against `base`, and one file's patch when `path` is given. */
export const changesScript = (base: string, path: string, output: Frame, branchComparison = false): string => `set -e
cd /work
set -- ${quote(base)} ${quote(path)} ${quote(output.begin)} ${quote(output.separator)} ${quote(output.end)}
${branchComparison ? 'base=$(git merge-base "$1" HEAD) || { echo "The room and its pinned default branch have no merge base." >&2; exit 1; }; shift; set -- "$base" "$@"' : ""}
index=$(mktemp)
trap 'rm -f "$index"' EXIT
cp .git/index "$index" 2>/dev/null || true
export GIT_INDEX_FILE="$index"
git add --all --intent-to-add
printf '%s' "$3"
git diff --no-renames --no-ext-diff --no-color --submodule=short -z --numstat "$1"
printf '%s' "$4"
git diff --no-renames --no-ext-diff --no-color --submodule=short -z --name-status "$1"
printf '%s' "$4"
if [ -n "$2" ]; then
  git --literal-pathspecs -c core.quotePath=false diff --no-renames --no-ext-diff --no-color --submodule=short "$1" -- "$2"
fi
printf '%s' "$5"`;

export function changesOutput(output: string, frame: Frame): { diff: Diff; patch: string } {
  const inner = framed(output, frame);
  const first = inner.indexOf(frame.separator);
  const second = inner.indexOf(frame.separator, first + frame.separator.length);
  if (first < 0 || second < 0) throw new Error("Unexpected output from the room's sandbox.");
  const numstat = inner.slice(0, first);
  const status = inner.slice(first + frame.separator.length, second);
  const patch = inner.slice(second + frame.separator.length);
  return { diff: diffFrom(numstat, status), patch };
}

/** One changed file's own stat entry and patch against `base`, without scanning the rest of the room's work. */
export const patchScript = (base: string, path: string, output: Frame, branchComparison = false): string => `set -e
cd /work
set -- ${quote(base)} ${quote(path)} ${quote(output.begin)} ${quote(output.separator)} ${quote(output.end)}
${branchComparison ? 'base=$(git merge-base "$1" HEAD) || { echo "The room and its pinned default branch have no merge base." >&2; exit 1; }; shift; set -- "$base" "$@"' : ""}
index=$(mktemp)
trap 'rm -f "$index"' EXIT
cp .git/index "$index" 2>/dev/null || true
export GIT_INDEX_FILE="$index"
git add --all --intent-to-add
printf '%s' "$3"
git --literal-pathspecs diff --no-renames --no-ext-diff --no-color --submodule=short -z --numstat "$1" -- "$2"
printf '%s' "$4"
git --literal-pathspecs diff --no-renames --no-ext-diff --no-color --submodule=short -z --name-status "$1" -- "$2"
printf '%s' "$4"
git --literal-pathspecs -c core.quotePath=false diff --no-renames --no-ext-diff --no-color --submodule=short "$1" -- "$2"
printf '%s' "$5"`;

/** One file's stat entry and patch, or undefined when it has no single changed-file entry in this read. */
export type PatchReading = { change: FileChange; patch: string };

export function patchOutput(output: string, frame: Frame, path: string): PatchReading | undefined {
  const { diff, patch } = changesOutput(output, frame);
  if (diff.files.length !== 1) return undefined;
  const change = diff.files[0];
  if (change?.path !== path) return undefined;
  return { change, patch };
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
      const first = line.indexOf("\t");
      const second = line.indexOf("\t", first + 1);
      const added = line.slice(0, first),
        removed = line.slice(first + 1, second),
        path = line.slice(second + 1);
      return { path, status: statuses.get(path) ?? "M", added: Number(added) || 0, removed: Number(removed) || 0 };
    });
  const sum = (key: "added" | "removed") => files.reduce((total, file) => total + file[key], 0);
  return { files, added: sum("added"), removed: sum("removed") };
}

/** A folder of the sandbox from the files listed below it: folders with counts, then files with their stats. */
export function folderPath(listing: string[], path: string, stats: Map<string, FileStat>): SandboxPath {
  const prefix = path ? `${path}/` : "";
  const below = listing.map((file) => file.slice(prefix.length));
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
    const full = path ? `${path}/${name}` : name;
    const stat = stats.get(full);
    if (stat) entries.push({ kind: "file", name, size: stat.size, modifiedAt: stat.modifiedAt });
  }
  return { kind: "folder", entries: entries.sort(byKindThenName) };
}

/** Folders first, then files, each by name. */
function byKindThenName(a: FileEntry, b: FileEntry): number {
  return Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.localeCompare(b.name);
}
