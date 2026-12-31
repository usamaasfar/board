import { createHash, randomUUID } from "node:crypto";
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
export const FILE_AREA = "/var/lib/board";

/** The file area refuses more placements once it already holds this many MiB. */
const FILE_AREA_LIMIT_MB = 256;

/** Largest decoded file one `sandbox_download` call carries. */
export const MAX_COPY_BYTES = 8 * 1024 * 1024;
/** Largest file count in one downloaded tree. */
const MAX_COPY_FILES = 512;
/** Longest path or relative path in one copy request, in UTF-8 bytes. */
const MAX_COPY_PATH_BYTES = 1024;
/** Longest single path segment, in UTF-8 bytes. */
const MAX_COPY_SEGMENT_BYTES = 255;
/** Total relative path bytes in one downloaded tree. */
const MAX_COPY_PATH_TOTAL_BYTES = 256 * 1024;
/** Deepest relative path in one downloaded tree. */
const MAX_COPY_DEPTH = 32;
/** Strict base64 shared by `room_send` and sandbox copy inputs. */
export const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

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

/** Whether a segment is a usable name in a path or tree. */
function validName(segment: string): boolean {
  return (
    segment.length > 0 &&
    Buffer.byteLength(segment, "utf8") <= MAX_COPY_SEGMENT_BYTES &&
    !segment.includes("/") &&
    !hasControl(segment) &&
    segment !== "." &&
    segment !== ".." &&
    segment.toLowerCase() !== ".git"
  );
}

/** Whether a path segment is allowed in download paths: no backslash either. */
const copySegment = (segment: string): boolean => validName(segment) && !segment.includes("\\");

/** A download path: the literal root and, when strictly under it, its relative path. */
export function downloadAddress(path: string): { root: typeof FILE_AREA | "/work"; relative: string } {
  if (hasControl(path)) throw new Error(`Path ${JSON.stringify(path)} contains a control character.`);
  if (Buffer.byteLength(path, "utf8") > MAX_COPY_PATH_BYTES)
    throw new Error(`Path ${JSON.stringify(path)} is longer than ${MAX_COPY_PATH_BYTES} bytes.`);
  const root =
    path === "/work" || path.startsWith("/work/")
      ? "/work"
      : path === FILE_AREA || path.startsWith(`${FILE_AREA}/`)
        ? FILE_AREA
        : undefined;
  if (!root)
    throw new Error(`Path ${JSON.stringify(path)} must be /work or ${FILE_AREA}, or strictly under one of them.`);
  const relative = path === root ? "" : path.slice(root.length + 1);
  if (relative) {
    for (const segment of relative.split("/")) {
      if (!segment || segment.includes("\\") || !copySegment(segment))
        throw new Error(
          `Path ${JSON.stringify(path)} must have segments without /, \\, control characters, ., .. or .git.`,
        );
    }
  } else if (path !== root) {
    throw new Error(`Path ${JSON.stringify(path)} must name a file or directory under /work/ or ${FILE_AREA}/.`);
  }
  return { root, relative };
}

/** Validates a downloaded tree's relative paths: limits, allowed segments, duplicates and file/directory conflicts. */
function validateDownloadTreePaths(paths: readonly string[]): void {
  if (!paths.length) throw new Error("A tree must contain at least one file.");
  if (paths.length > MAX_COPY_FILES) throw new Error(`A tree holds at most ${MAX_COPY_FILES} files.`);
  const files = new Set<string>();
  const dirs = new Set<string>();
  let totalBytes = 0;
  for (const path of paths) {
    if (!path) throw new Error("Each tree file needs a relative path.");
    const bytes = Buffer.byteLength(path, "utf8");
    if (bytes > MAX_COPY_PATH_BYTES)
      throw new Error(`Relative path ${JSON.stringify(path)} is longer than ${MAX_COPY_PATH_BYTES} bytes.`);
    totalBytes += bytes;
    if (totalBytes > MAX_COPY_PATH_TOTAL_BYTES)
      throw new Error(`The tree's relative paths total more than ${MAX_COPY_PATH_TOTAL_BYTES} bytes.`);
    const segments = path.split("/");
    if (segments.length > MAX_COPY_DEPTH)
      throw new Error(`Relative path ${JSON.stringify(path)} is deeper than ${MAX_COPY_DEPTH} segments.`);
    for (const segment of segments) {
      if (!segment || !copySegment(segment))
        throw new Error(
          `Relative path ${JSON.stringify(path)} must have segments without /, \\, control characters, ., .. or .git.`,
        );
    }
    if (files.has(path)) throw new Error(`Relative path ${JSON.stringify(path)} appears more than once.`);
    files.add(path);
    for (let i = 1; i < segments.length; i++) dirs.add(segments.slice(0, i).join("/"));
  }
  for (const path of files) {
    if (dirs.has(path)) throw new Error(`Relative path ${JSON.stringify(path)} is both a file and a directory.`);
  }
}

/** A downloaded regular file or directory tree, with base64 file data for the JSON reply. */
export type CopyDownloadResult =
  | { kind: "file"; path: string; size: number; sha256: string; data: string }
  | {
      kind: "tree";
      path: string;
      files: { path: string; size: number; sha256: string; data: string }[];
    };

/** A parsed download container: metadata verified against the raw bytes copied out of the VM. */
type ParsedDownload =
  | { kind: "file"; size: number; sha256: string; bytes: Buffer }
  | { kind: "tree"; files: { path: string; size: number; sha256: string; bytes: Buffer }[] };

/** Validates the downloaded container (header length + JSON metadata + raw bytes) before the host uses it. */
export function parseDownloadContainer(buffer: Buffer): ParsedDownload {
  const invalid = () => new Error("Unexpected output from the room's sandbox.");
  if (buffer.length < 4) throw invalid();
  const headerLength = buffer.readUInt32BE(0);
  if (headerLength < 2 || headerLength > buffer.length - 4) throw invalid();
  let meta: unknown;
  try {
    meta = JSON.parse(buffer.subarray(4, 4 + headerLength).toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw invalid();
  const record = meta as Record<string, unknown>;
  const keys = Object.keys(record).sort().join("\0");
  const raw = buffer.subarray(4 + headerLength);
  if (record.kind === "file") {
    if (
      keys !== "kind\0sha256\0size" ||
      !Number.isSafeInteger(record.size) ||
      (record.size as number) < 0 ||
      (record.size as number) > MAX_COPY_BYTES ||
      typeof record.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(record.sha256)
    )
      throw invalid();
    if (raw.length !== record.size) throw invalid();
    const sha256 = createHash("sha256").update(raw).digest("hex");
    if (sha256 !== record.sha256) throw new Error("Downloaded file checksum mismatch.");
    return { kind: "file", size: raw.length, sha256, bytes: Buffer.from(raw) };
  }
  if (record.kind === "tree") {
    if (
      keys !== "files\0kind" ||
      !Array.isArray(record.files) ||
      !record.files.length ||
      record.files.length > MAX_COPY_FILES
    )
      throw invalid();
    const entries: { path: string; size: number; sha256: string }[] = [];
    let total = 0;
    for (const entry of record.files) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalid();
      const item = entry as Record<string, unknown>;
      if (Object.keys(item).sort().join("\0") !== "path\0sha256\0size") throw invalid();
      if (
        typeof item.path !== "string" ||
        typeof item.sha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(item.sha256) ||
        !Number.isSafeInteger(item.size) ||
        (item.size as number) < 0 ||
        (item.size as number) > MAX_COPY_BYTES
      )
        throw invalid();
      total += item.size as number;
      if (total > MAX_COPY_BYTES) throw invalid();
      entries.push({ path: item.path, size: item.size as number, sha256: item.sha256 });
    }
    try {
      validateDownloadTreePaths(entries.map((entry) => entry.path));
    } catch {
      throw invalid();
    }
    if (raw.length !== total) throw invalid();
    let offset = 0;
    const files: { path: string; size: number; sha256: string; bytes: Buffer }[] = [];
    for (const entry of entries) {
      const slice = raw.subarray(offset, offset + entry.size);
      offset += entry.size;
      const sha256 = createHash("sha256").update(slice).digest("hex");
      if (sha256 !== entry.sha256) throw new Error("Downloaded tree file checksum mismatch.");
      files.push({ path: entry.path, size: entry.size, sha256, bytes: Buffer.from(slice) });
    }
    return { kind: "tree", files };
  }
  throw invalid();
}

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

/**
 * Splits a bare filename for `name-2.ext` collision names; dot-leading names are refused earlier. A `.tar.*` archive
 * keeps both suffixes (`folder-2.tar.gz`).
 */
export function splitFilename(filename: string): { stem: string; ext: string } {
  const parts = filename.split(".");
  if (parts.length >= 3 && parts[parts.length - 2]?.toLowerCase() === "tar") {
    const stem = parts.slice(0, -2).join(".");
    if (stem) return { stem, ext: `.${parts.slice(-2).join(".")}` };
  }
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

/**
 * The in-VM download script's Node program. It receives the root, relative path and temp path as quoted argv values,
 * never embeds untrusted data in the program, and stays read-only outside its own temp container. It opens files and
 * directories descriptor-relatively with `O_NOFOLLOW`/`O_NONBLOCK`, checks `fstat`, refuses symlinks and special
 * files anywhere naming the path, skips `.git`, omits empty directories, counts every other visited entry against
 * `MAX_VISITED_ENTRIES`, and enforces the file-count, raw-size, path/depth and total-path bounds. It writes one
 * metadata-plus-raw-bytes container to the temp file for the host to download and verify; nothing is written to the
 * room's file area or checkout.
 */
const DOWNLOAD_NODE_SCRIPT = String.raw`import fs from "node:fs";
import crypto from "node:crypto";

const O = fs.constants;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_FILES = 512;
const MAX_VISITED_ENTRIES = 4096;
const MAX_PATH = 1024;
const MAX_SEGMENT = 255;
const MAX_TOTAL_PATH = 256 * 1024;
const MAX_DEPTH = 32;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const fail = (message) => { throw new Error(message); };
const fdPath = (fd, name) => "/proc/self/fd/" + fd + "/" + name;
const close = (fd) => { if (fd !== undefined) try { fs.closeSync(fd); } catch {} };
const nameOk = (name) =>
  typeof name === "string" &&
  name.length > 0 &&
  Buffer.byteLength(name, "utf8") <= MAX_SEGMENT &&
  !name.includes("/") &&
  !name.includes("\\") &&
  !CONTROL.test(name) &&
  name !== "." &&
  name !== ".." &&
  name.toLowerCase() !== ".git";

function writeAll(fd, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) fail("Could not write to the download container.");
    offset += written;
  }
}

function openRoot(root) {
  if (
    typeof root !== "string" ||
    !root.startsWith("/") ||
    root === "/" ||
    root.endsWith("/") ||
    root.includes("\\") ||
    CONTROL.test(root)
  )
    fail("Invalid sandbox root.");
  let fd;
  try {
    fd = fs.openSync(root, O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW | O.O_NONBLOCK);
  } catch (error) {
    if (error.code === "ENOENT") fail("No directory at " + root + ".");
    if (error.code === "ELOOP") fail(root + " is a symbolic link; refusing to follow it.");
    fail("Cannot open " + root + ": " + error.message);
  }
  try {
    const real = fs.readlinkSync("/proc/self/fd/" + fd);
    if (real !== root) fail(root + " resolves to " + real + "; refusing to follow it.");
  } catch (error) {
    close(fd);
    if (error && error.message) throw error;
    fail("Cannot verify " + root + ".");
  }
  return fd;
}

function writeDownloadContainer(tempPath, meta, buffers) {
  const header = Buffer.from(JSON.stringify(meta), "utf8");
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(header.length, 0);
  let fd;
  let created = false;
  try {
    try {
      fd = fs.openSync(tempPath, O.O_WRONLY | O.O_CREAT | O.O_EXCL | O.O_NOFOLLOW, 0o600);
      created = true;
    } catch (error) {
      if (error.code === "EEXIST") fail("The download temp file already exists.");
      fail("Cannot create download temp file: " + error.message);
    }
    writeAll(fd, prefix);
    writeAll(fd, header);
    for (const bytes of buffers) writeAll(fd, bytes);
    fs.fsyncSync(fd);
    close(fd);
    fd = undefined;
    created = false;
  } finally {
    close(fd);
    if (created) try { fs.unlinkSync(tempPath); } catch {}
  }
}

function readFileFrom(parentFd, name, full, expected) {
  let fd;
  try {
    fd = fs.openSync(fdPath(parentFd, name), O.O_RDONLY | O.O_NOFOLLOW | O.O_NONBLOCK);
  } catch (error) {
    if (error.code === "ELOOP") fail(full + " is a symbolic link; refusing to follow it.");
    fail("Cannot open " + full + ": " + error.message);
  }
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) fail(full + " is a special file; only regular files and directories are downloaded.");
    if (opened.dev !== expected.dev || opened.ino !== expected.ino)
      fail(full + " changed while reading; refusing.");
    if (opened.size > MAX_FILE) fail(full + " is " + opened.size + " bytes; downloads are limited to 8 MiB.");
    const chunks = [];
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let size = 0;
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (count <= 0) break;
      size += count;
      if (size > MAX_FILE) fail(full + " is larger than 8 MiB; refusing to download it.");
      chunks.push(Buffer.from(buffer.subarray(0, count)));
    }
    return Buffer.concat(chunks, size);
  } finally {
    close(fd);
  }
}

function walkTree(dirFd, relPrefix, depth, rootLabel, files, state) {
  const names = fs.readdirSync("/proc/self/fd/" + dirFd).sort();
  for (const name of names) {
    if (name.toLowerCase() === ".git") continue;
    state.visited += 1;
    if (state.visited > MAX_VISITED_ENTRIES)
      fail("The downloaded tree has more than " + MAX_VISITED_ENTRIES + " visited entries.");
    const rel = relPrefix ? relPrefix + "/" + name : name;
    const full = rootLabel + "/" + rel;
    if (!nameOk(name)) fail(full + " is not a valid tree path name.");
    let stat;
    try {
      stat = fs.lstatSync(fdPath(dirFd, name));
    } catch (error) {
      fail("Cannot inspect " + full + ": " + error.message);
    }
    if (stat.isSymbolicLink()) fail(full + " is a symbolic link; refusing to follow it.");
    if (stat.isDirectory()) {
      if (depth + 1 > MAX_DEPTH) fail(full + " is deeper than " + MAX_DEPTH + " levels.");
      let child;
      try {
        child = fs.openSync(fdPath(dirFd, name), O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW | O.O_NONBLOCK);
      } catch (error) {
        if (error.code === "ELOOP") fail(full + " is a symbolic link; refusing to follow it.");
        fail("Cannot open " + full + ": " + error.message);
      }
      try {
        const opened = fs.fstatSync(child);
        if (!opened.isDirectory() || opened.dev !== stat.dev || opened.ino !== stat.ino)
          fail(full + " changed while reading; refusing.");
        walkTree(child, rel, depth + 1, rootLabel, files, state);
      } finally {
        close(child);
      }
      continue;
    }
    if (!stat.isFile()) fail(full + " is a special file; only regular files and directories are downloaded.");
    const segments = rel.split("/");
    if (segments.length > MAX_DEPTH) fail(full + " is deeper than " + MAX_DEPTH + " levels.");
    const pathBytes = Buffer.byteLength(rel, "utf8");
    if (pathBytes > MAX_PATH) fail(full + " has a relative path longer than " + MAX_PATH + " bytes.");
    state.totalPath += pathBytes;
    if (state.totalPath > MAX_TOTAL_PATH)
      fail("The downloaded tree has more than " + MAX_TOTAL_PATH + " bytes of relative paths.");
    state.fileCount += 1;
    if (state.fileCount > MAX_FILES) fail("The downloaded tree has more than " + MAX_FILES + " files.");
    const bytes = readFileFrom(dirFd, name, full, stat);
    state.totalSize += bytes.length;
    if (state.totalSize > MAX_FILE) fail("The downloaded tree is larger than 8 MiB.");
    files.push({ path: rel, bytes });
  }
}

function writeTreeContainer(tempPath, label, files) {
  if (!files.length) fail(label + " contains no files to download.");
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  writeDownloadContainer(
    tempPath,
    {
      kind: "tree",
      files: files.map((file) => ({
        path: file.path,
        size: file.bytes.length,
        sha256: crypto.createHash("sha256").update(file.bytes).digest("hex"),
      })),
    },
    files.map((file) => file.bytes),
  );
  process.stdout.write("ok\n");
}

function doDownload(root, relative, tempPath) {
  let segments = [];
  if (relative !== "") {
    if (typeof relative !== "string" || Buffer.byteLength(relative, "utf8") > MAX_PATH) fail("Invalid sandbox path.");
    segments = relative.split("/");
    for (const segment of segments) if (!nameOk(segment)) fail("Invalid sandbox path.");
  }
  if (typeof tempPath !== "string" || !tempPath.startsWith("/tmp/") || Buffer.byteLength(tempPath, "utf8") > 1024)
    fail("Invalid download temp path.");
  const rootFd = openRoot(root);
  let current = rootFd;
  let owned = false;
  try {
    if (!segments.length) {
      const files = [];
      const state = { visited: 0, fileCount: 0, totalSize: 0, totalPath: 0 };
      walkTree(rootFd, "", 0, root, files, state);
      writeTreeContainer(tempPath, root, files);
      return;
    }
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i];
      const full = root + "/" + segments.slice(0, i + 1).join("/");
      let next;
      try {
        next = fs.openSync(fdPath(current, segment), O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW | O.O_NONBLOCK);
      } catch (error) {
        if (error.code === "ENOENT") fail("No file or directory at " + root + "/" + relative + ".");
        if (error.code === "ELOOP") fail(full + " is a symbolic link; refusing to follow it.");
        if (error.code === "ENOTDIR") fail(full + " is not a directory.");
        fail("Cannot open " + full + ": " + error.message);
      }
      if (owned) close(current);
      current = next;
      owned = true;
    }
    const base = segments[segments.length - 1];
    const full = root + "/" + relative;
    let stat;
    try {
      stat = fs.lstatSync(fdPath(current, base));
    } catch (error) {
      if (error.code === "ENOENT") fail("No file or directory at " + full + ".");
      fail("Cannot inspect " + full + ": " + error.message);
    }
    if (stat.isSymbolicLink()) fail(full + " is a symbolic link; refusing to follow it.");
    if (stat.isDirectory()) {
      let dirFd;
      try {
        dirFd = fs.openSync(fdPath(current, base), O.O_RDONLY | O.O_DIRECTORY | O.O_NOFOLLOW | O.O_NONBLOCK);
      } catch (error) {
        if (error.code === "ELOOP") fail(full + " is a symbolic link; refusing to follow it.");
        fail("Cannot open " + full + ": " + error.message);
      }
      try {
        const opened = fs.fstatSync(dirFd);
        if (!opened.isDirectory() || opened.dev !== stat.dev || opened.ino !== stat.ino)
          fail(full + " changed while reading; refusing.");
        const files = [];
        const state = { visited: 0, fileCount: 0, totalSize: 0, totalPath: 0 };
        walkTree(dirFd, "", 0, full, files, state);
        writeTreeContainer(tempPath, full, files);
      } finally {
        close(dirFd);
      }
      return;
    }
    if (!stat.isFile()) fail(full + " is a special file; only regular files and directories are downloaded.");
    const bytes = readFileFrom(current, base, full, stat);
    writeDownloadContainer(
      tempPath,
      {
        kind: "file",
        size: bytes.length,
        sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      },
      [bytes],
    );
    process.stdout.write("ok\n");
  } finally {
    if (owned) close(current);
    close(rootFd);
  }
}
try {
  const argv = process.argv.slice(2);
  if (argv.length === 3) doDownload(argv[0], argv[1], argv[2]);
  else fail("Invalid download command.");
} catch (error) {
  process.stderr.write((error && error.message ? error.message : String(error)) + "\n");
  process.exit(1);
}`;

/**
 * Runs the download Node script in the VM. The shell checks Node before any read or mutation, then passes only quoted
 * path argv values to `node --input-type=module -`; the program itself arrives on stdin as a fixed here-doc.
 */
export function downloadScript(root: string, relative: string, tempPath: string): string {
  const words = [root, relative, tempPath].map(quote).join(" ");
  return `set -e
if ! command -v node >/dev/null 2>&1; then
  printf '%s\\n' 'Node.js is required in the room sandbox image for sandbox_download (checked on each download call); use the node:24 image or another with node on PATH.' >&2
  exit 1
fi
node --input-type=module - ${words} <<'BOARD_DOWNLOAD_NODE_EOF'
${DOWNLOAD_NODE_SCRIPT}
BOARD_DOWNLOAD_NODE_EOF`;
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
