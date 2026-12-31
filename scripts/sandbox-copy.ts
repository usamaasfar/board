#!/usr/bin/env bun
// Attaches one local file to a room message through room_send, or downloads one remote file or directory tree to a
// local destination, without putting raw bytes in model context. Self-contained like scripts/room-wait.ts; the Board
// must be reachable at a loopback MCP URL and `sandbox_download` requires Node.js in the sandbox image when called.
//
// Usage:
//   bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] upload [--message TEXT] URL ROOM LOCAL_FILE [NAME]
//   bun '/absolute/path/sandbox-copy.ts' [--timeout SECONDS] download URL ROOM REMOTE_PATH LOCAL_DEST
//
// --timeout is per MCP request in seconds (default 120, positive and at most 3600). Upload sends one regular file
// (≤2 MiB decoded, bare attachment name) as a room_send attachment; folder uploads must be archived on the host first
// with tar and uploaded as one file. Download uses one sandbox_download call (≤512 files, ≤8 MiB total, ≤4096 visited
// entries), refuses remote symlinks/special files anywhere, skips `.git` and empty directories, validates every
// manifest and hash, preflights local collisions, and publishes each local file complete (hidden 0600 temp, fsync,
// no-clobber hard link). Trees are not atomic: on failure, files already published remain complete; no rollback,
// no overwrite.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  type Stats,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, parse, resolve, sep } from "node:path";

const MAX_ATTACH_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TREE_FILES = 512;
const MAX_TREE_DEPTH = 32;
const MAX_PATH_BYTES = 1024;
const MAX_SEGMENT_BYTES = 255;
const MAX_TOTAL_PATH_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const concise = (text: string, max = 800): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};
const hasControl = (value: string): boolean =>
  [...value].some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });

function usage(reason: string): never {
  console.error(`sandbox-copy: ${reason}`);
  console.error(
    "Usage: sandbox-copy [--timeout SECONDS] upload [--message TEXT] URL ROOM LOCAL_FILE [NAME]\n" +
      "       sandbox-copy [--timeout SECONDS] download URL ROOM REMOTE_PATH LOCAL_DEST",
  );
  process.exit(2);
}

function validSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    Buffer.byteLength(segment, "utf8") <= MAX_SEGMENT_BYTES &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !hasControl(segment) &&
    segment !== "." &&
    segment !== ".." &&
    segment.toLowerCase() !== ".git"
  );
}

function validAttachmentName(name: string): boolean {
  return (
    name.length > 0 &&
    Buffer.byteLength(name, "utf8") <= 128 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !hasControl(name) &&
    !name.startsWith(".")
  );
}

function validRemotePath(path: string): boolean {
  if (hasControl(path) || Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES) return false;
  const root =
    path === "/work" || path.startsWith("/work/")
      ? "/work"
      : path === "/var/lib/board" || path.startsWith("/var/lib/board/")
        ? "/var/lib/board"
        : undefined;
  if (!root) return false;
  if (path === root) return true;
  const relative = path.slice(root.length + 1);
  return relative.length > 0 && relative.split("/").every(validSegment);
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function writeAll(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) throw new Error("Could not write file.");
    offset += written;
  }
}

function lstatMaybe(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw new Error(`Cannot inspect ${JSON.stringify(path)}: ${messageOf(error)}`, { cause: error });
  }
}

/** Checks every component with lstat, refusing symlink components and non-directory parents. */
function checkLocalComponents(abs: string, label: string, mustExist: boolean): Stats | undefined {
  const root = parse(abs).root;
  const parts = abs.slice(root.length).split(sep).filter(Boolean);
  if (!parts.length) {
    const stat = lstatMaybe(abs);
    if (!stat && mustExist) throw new Error(`${label} ${JSON.stringify(abs)} does not exist.`);
    if (stat?.isSymbolicLink()) throw new Error(`${label} ${JSON.stringify(abs)} is a symbolic link; refusing.`);
    return stat;
  }
  let current = root;
  let final: Stats | undefined;
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index] as string);
    let stat: Stats;
    try {
      stat = lstatSync(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        if (mustExist) throw new Error(`${label} ${JSON.stringify(abs)} does not exist.`, { cause: error });
        return undefined;
      }
      throw new Error(`Cannot inspect ${label} ${JSON.stringify(abs)}: ${messageOf(error)}`, { cause: error });
    }
    if (stat.isSymbolicLink())
      throw new Error(
        `${label} ${JSON.stringify(abs)} has symbolic link component ${JSON.stringify(current)}; refusing.`,
      );
    if (index < parts.length - 1 && !stat.isDirectory())
      throw new Error(
        `${label} ${JSON.stringify(abs)} has non-directory component ${JSON.stringify(current)}; refusing.`,
      );
    final = stat;
  }
  if (!final && mustExist) throw new Error(`${label} ${JSON.stringify(abs)} does not exist.`);
  return final;
}

/** Creates missing local directories one component at a time, refusing symlink and non-directory components. */
function ensureLocalDirectory(abs: string, label: string): void {
  const root = parse(abs).root;
  const parts = abs.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    let stat: Stats | undefined;
    try {
      stat = lstatSync(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT")
        throw new Error(`Cannot inspect ${label} ${JSON.stringify(abs)}: ${messageOf(error)}`, { cause: error });
      try {
        mkdirSync(current, { mode: 0o755 });
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST")
          throw new Error(`Could not create ${label} ${JSON.stringify(abs)}: ${messageOf(mkdirError)}`, {
            cause: mkdirError,
          });
      }
      try {
        stat = lstatSync(current);
      } catch (again) {
        throw new Error(`Could not inspect ${label} ${JSON.stringify(abs)}: ${messageOf(again)}`, { cause: again });
      }
    }
    if (!stat) throw new Error(`Could not create ${label} ${JSON.stringify(abs)}.`);
    if (stat.isSymbolicLink())
      throw new Error(
        `${label} ${JSON.stringify(abs)} has symbolic link component ${JSON.stringify(current)}; refusing.`,
      );
    if (!stat.isDirectory())
      throw new Error(
        `${label} ${JSON.stringify(abs)} has non-directory component ${JSON.stringify(current)}; refusing.`,
      );
  }
}

function readLocalFile(abs: string, max: number): Buffer {
  let fd: number | undefined;
  try {
    fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Source ${JSON.stringify(abs)} is not a regular file.`);
    if (stat.size > max)
      throw new Error(`Source ${JSON.stringify(abs)} is ${stat.size} bytes; files are limited to ${max} bytes.`);
    const bytes = readFileSync(fd);
    if (bytes.length > max)
      throw new Error(`Source ${JSON.stringify(abs)} grew past ${max} bytes while reading; refusing.`);
    return bytes;
  } catch (error) {
    if (error instanceof Error && error.message.includes("Source ")) throw error;
    throw new Error(`Cannot read source ${JSON.stringify(abs)}: ${messageOf(error)}`, { cause: error });
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {
        /* Best-effort close. */
      }
  }
}

/** Publishes one local file complete and without overwriting: hidden 0600 temp, fsync, no-clobber hard link, unlink. */
function publishLocalFile(target: string, bytes: Uint8Array, label: string): void {
  const temp = join(dirname(target), `.board-copy-${randomUUID()}.tmp`);
  let fd: number | undefined;
  let created = false;
  try {
    try {
      fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      created = true;
    } catch (error) {
      throw new Error(`Could not create a temporary file for ${label}: ${messageOf(error)}`, { cause: error });
    }
    writeAll(fd, bytes);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    try {
      linkSync(temp, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error(`${label} already exists; nothing was overwritten.`, { cause: error });
      throw new Error(`Could not publish ${label}: ${messageOf(error)}`, { cause: error });
    }
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {
        /* Best-effort close. */
      }
    if (created)
      try {
        unlinkSync(temp);
      } catch {
        /* Best-effort cleanup. */
      }
  }
}

type DownloadManifest =
  | { kind: "file"; size: number; data: Buffer }
  | { kind: "tree"; files: { path: string; size: number; data: Buffer }[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
};

function decodeStrictBase64(data: string, label: string): Buffer {
  if (!BASE64.test(data)) throw new Error(`${label} is not strict base64.`);
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) throw new Error(`${label} is not strict base64.`);
  return bytes;
}

function validateTreeManifestPaths(paths: readonly string[], requested: string): void {
  if (!paths.length) throw new Error(`Download ${JSON.stringify(requested)} returned an empty tree.`);
  if (paths.length > MAX_TREE_FILES)
    throw new Error(`Download ${JSON.stringify(requested)} returned more than ${MAX_TREE_FILES} files.`);
  const seen = new Set<string>();
  const dirs = new Set<string>();
  let totalPath = 0;
  for (const path of paths) {
    const bytes = Buffer.byteLength(path, "utf8");
    if (!path || bytes > MAX_PATH_BYTES || totalPath + bytes > MAX_TOTAL_PATH_BYTES)
      throw new Error(`Download ${JSON.stringify(requested)} returned an invalid relative path.`);
    totalPath += bytes;
    const segments = path.split("/");
    if (segments.length > MAX_TREE_DEPTH)
      throw new Error(`Download ${JSON.stringify(requested)} returned a path deeper than ${MAX_TREE_DEPTH}.`);
    for (const segment of segments) {
      if (!validSegment(segment))
        throw new Error(`Download ${JSON.stringify(requested)} returned an invalid relative path.`);
    }
    if (seen.has(path)) throw new Error(`Download ${JSON.stringify(requested)} returned a duplicate relative path.`);
    seen.add(path);
    for (let index = 1; index < segments.length; index++) dirs.add(segments.slice(0, index).join("/"));
  }
  for (const path of seen) {
    if (dirs.has(path))
      throw new Error(`Download ${JSON.stringify(requested)} returned a path that is both a file and a directory.`);
  }
}

function validateDownloadManifest(text: string, requested: string): DownloadManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Download ${JSON.stringify(requested)} returned invalid JSON.`);
  }
  const invalid = (reason: string) => new Error(`Download ${JSON.stringify(requested)} ${reason}.`);
  if (!isRecord(value)) throw invalid("returned an invalid manifest");
  if (value.kind === "file") {
    if (
      !exactKeys(value, ["kind", "path", "size", "sha256", "data"]) ||
      value.path !== requested ||
      !Number.isSafeInteger(value.size) ||
      (value.size as number) < 0 ||
      (value.size as number) > MAX_FILE_BYTES ||
      typeof value.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(value.sha256) ||
      typeof value.data !== "string"
    )
      throw invalid("returned an invalid file manifest");
    const bytes = decodeStrictBase64(value.data, `Download ${JSON.stringify(requested)} data`);
    if (bytes.length !== value.size) throw invalid("size does not match its data");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== value.sha256) throw invalid("sha256 does not match its data");
    return { kind: "file", size: value.size as number, data: bytes };
  }
  if (value.kind === "tree") {
    if (!exactKeys(value, ["kind", "path", "files"]) || value.path !== requested || !Array.isArray(value.files))
      throw invalid("returned an invalid tree manifest");
    for (const raw of value.files) {
      if (
        !isRecord(raw) ||
        !exactKeys(raw, ["path", "size", "sha256", "data"]) ||
        typeof raw.path !== "string" ||
        !Number.isSafeInteger(raw.size) ||
        (raw.size as number) < 0 ||
        (raw.size as number) > MAX_FILE_BYTES ||
        typeof raw.sha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(raw.sha256) ||
        typeof raw.data !== "string"
      )
        throw invalid("returned an invalid tree file entry");
    }
    const entries = value.files as { path: string; size: number; sha256: string; data: string }[];
    validateTreeManifestPaths(
      entries.map((entry) => entry.path),
      requested,
    );
    let total = 0;
    const files: { path: string; size: number; data: Buffer }[] = [];
    for (const entry of entries) {
      const bytes = decodeStrictBase64(
        entry.data,
        `Download ${JSON.stringify(requested)} file ${JSON.stringify(entry.path)} data`,
      );
      if (bytes.length !== entry.size) throw invalid(`file ${JSON.stringify(entry.path)} size does not match its data`);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (sha256 !== entry.sha256) throw invalid(`file ${JSON.stringify(entry.path)} sha256 does not match its data`);
      total += entry.size;
      if (total > MAX_FILE_BYTES) throw invalid("returned a tree larger than 8 MiB");
      files.push({ path: entry.path, size: entry.size, data: bytes });
    }
    return { kind: "tree", files };
  }
  throw invalid("returned an unknown manifest kind");
}

const shutdown = new AbortController();
let interruptCode: number | undefined;
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.once(signal, () => {
    if (interruptCode === undefined) interruptCode = code;
    shutdown.abort(new Error("Interrupted."));
  });
}

let nextRequestId = 1;

function createClient(url: string, timeoutSeconds: number) {
  async function callTool(name: string, args: unknown): Promise<string> {
    if (shutdown.signal.aborted) throw new Error("Interrupted.");
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`Request timed out after ${timeoutSeconds} s.`)),
      Math.ceil(timeoutSeconds * 1000),
    );
    const onShutdown = () => controller.abort(new Error("Interrupted."));
    shutdown.signal.addEventListener("abort", onShutdown, { once: true });
    const id = nextRequestId++;
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`${name} failed: HTTP ${response.status}.`);
      const declaredLength = response.headers.get("content-length");
      if (declaredLength !== null && /^[0-9]+$/.test(declaredLength) && Number(declaredLength) > MAX_RESPONSE_BYTES)
        throw new Error(`${name} returned a response that is too large.`);
      const body = await response.text();
      if (Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES)
        throw new Error(`${name} returned a response that is too large.`);
      const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      let envelope:
        | {
            jsonrpc?: string;
            id?: number;
            error?: { message?: unknown };
            result?: { content?: unknown; isError?: boolean };
          }
        | undefined;
      try {
        if (type === "application/json") envelope = JSON.parse(body);
        else if (type === "text/event-stream") {
          const messages = body.split(/\r?\n\r?\n/).flatMap((frame) => {
            const data = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).replace(/^ /, ""))
              .join("\n");
            return data ? [JSON.parse(data)] : [];
          });
          envelope = messages.find((message) => message?.jsonrpc === "2.0" && message.id === id);
        }
      } catch {
        throw new Error(`Invalid MCP response from ${name}.`);
      }
      if (!envelope || envelope.jsonrpc !== "2.0" || envelope.id !== id)
        throw new Error(`Invalid MCP response from ${name}.`);
      if (envelope.error) {
        const message = typeof envelope.error.message === "string" ? envelope.error.message : "unknown JSON-RPC error";
        throw new Error(`${name} failed: ${concise(message, 500)}`);
      }
      const result = envelope.result;
      if (
        !result ||
        !Array.isArray(result.content) ||
        result.content.length !== 1 ||
        !isRecord(result.content[0]) ||
        result.content[0].type !== "text" ||
        typeof result.content[0].text !== "string" ||
        (result.isError !== undefined && typeof result.isError !== "boolean")
      )
        throw new Error(`Invalid MCP result from ${name}.`);
      if (result.isError === true)
        throw new Error(
          concise(result.content[0].text as string, 700) || `${name} failed with an empty error message.`,
        );
      return result.content[0].text as string;
    } catch (error) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason;
        throw reason instanceof Error ? reason : new Error("Request aborted.");
      }
      if (error instanceof Error) throw error;
      throw new Error(String(error), { cause: error });
    } finally {
      clearTimeout(timer);
      shutdown.signal.removeEventListener("abort", onShutdown);
    }
  }

  return {
    async send(room: number, message: string, files: { filename: string; data: string }[]) {
      return callTool("room_send", { room, message, files });
    },
    async download(room: number, path: string) {
      const text = await callTool("sandbox_download", { room, path });
      return validateDownloadManifest(text, path);
    },
  };
}

type Client = ReturnType<typeof createClient>;

async function upload(
  room: number,
  sourcePath: string,
  remoteName: string | undefined,
  message: string | undefined,
  client: Client,
): Promise<string> {
  const abs = resolve(sourcePath);
  const sourceStat = checkLocalComponents(abs, "source", true);
  if (!sourceStat) throw new Error(`Source ${JSON.stringify(abs)} does not exist.`);
  if (sourceStat.isDirectory())
    throw new Error(
      `Source ${JSON.stringify(abs)} is a directory; upload accepts one regular file. To send a folder, archive it on the host first (for example tar -czf folder.tar.gz -C parent folder) and upload the archive as a single file.`,
    );
  if (!sourceStat.isFile())
    throw new Error(`Source ${JSON.stringify(abs)} is not a regular file; upload accepts one regular file.`);
  const filename = remoteName ?? basename(abs);
  if (!validAttachmentName(filename))
    throw new Error(
      `Attachment name ${JSON.stringify(filename)} must be a bare name of at most 128 bytes without /, \\, control characters or a leading dot.`,
    );
  if (sourceStat.size > MAX_ATTACH_BYTES)
    throw new Error(
      `Source ${JSON.stringify(abs)} is ${sourceStat.size} bytes; room_send attachments are limited to ${MAX_ATTACH_BYTES} bytes (2 MiB) decoded per file and in total. Split larger files or archive folders on the host with tar and upload the archive if it fits.`,
    );
  const bytes = readLocalFile(abs, MAX_ATTACH_BYTES);
  let text: string;
  try {
    text = await client.send(room, message ?? `Attached ${filename}`, [{ filename, data: bytes.toString("base64") }]);
  } catch (error) {
    throw new Error(
      `Upload ${JSON.stringify(abs)} as ${JSON.stringify(filename)} failed: ${concise(messageOf(error), 700)}`,
      { cause: error },
    );
  }
  return concise(text, 1000);
}

async function download(room: number, remotePath: string, localDest: string, client: Client): Promise<string> {
  if (!validRemotePath(remotePath))
    throw new Error(
      `Remote path ${JSON.stringify(remotePath)} must be /work or /var/lib/board, or strictly under one of them, without control characters, backslashes, ., .. or .git segments (at most 1024 bytes).`,
    );
  const destAbs = resolve(localDest);
  checkLocalComponents(destAbs, "destination", false);
  let manifest: DownloadManifest;
  try {
    manifest = await client.download(room, remotePath);
  } catch (error) {
    throw new Error(`${concise(messageOf(error), 750)} (destination ${JSON.stringify(destAbs)})`, { cause: error });
  }
  if (manifest.kind === "file") {
    const existing = checkLocalComponents(destAbs, "destination", false);
    if (existing)
      throw new Error(`Local destination ${JSON.stringify(destAbs)} already exists; nothing was overwritten.`);
    ensureLocalDirectory(dirname(destAbs), "destination");
    checkLocalComponents(destAbs, "destination", false);
    try {
      publishLocalFile(destAbs, manifest.data, `Local destination ${JSON.stringify(destAbs)}`);
    } catch (error) {
      throw new Error(
        `Download ${JSON.stringify(remotePath)} to ${JSON.stringify(destAbs)} failed: ${messageOf(error)}`,
        { cause: error },
      );
    }
    return `Downloaded ${remotePath} (${sizeLabel(manifest.size)}) to ${destAbs}`;
  }
  const rootStat = checkLocalComponents(destAbs, "destination", false);
  if (rootStat && !rootStat.isDirectory())
    throw new Error(
      `Local destination ${JSON.stringify(destAbs)} exists and is not a directory; nothing was overwritten.`,
    );
  const files = manifest.files
    .map((file) => ({ ...file, local: join(destAbs, file.path) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of files) {
    const existing = checkLocalComponents(file.local, "destination", false);
    if (existing)
      throw new Error(`Local destination ${JSON.stringify(file.local)} already exists; nothing was overwritten.`);
  }
  ensureLocalDirectory(destAbs, "destination");
  const dirs = [...new Set(files.map((file) => dirname(file.local)))].sort(
    (a, b) => a.length - b.length || (a < b ? -1 : 1),
  );
  for (const dir of dirs) ensureLocalDirectory(dir, "destination");
  let published = 0;
  let publishedBytes = 0;
  for (const file of files) {
    try {
      checkLocalComponents(file.local, "destination", false);
      publishLocalFile(file.local, file.data, `Local destination ${JSON.stringify(file.local)}`);
    } catch (error) {
      throw new Error(
        `Download ${JSON.stringify(remotePath)} to ${JSON.stringify(destAbs)} failed at ${JSON.stringify(file.path)}: ${messageOf(error)} Files already published remain complete; trees are not atomic, with no rollback or overwrite.`,
        { cause: error },
      );
    }
    published++;
    publishedBytes += file.size;
  }
  return `Downloaded ${published} file(s) (${sizeLabel(publishedBytes)}) from ${remotePath} to ${destAbs}`;
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  let timeout = 120;
  let timeoutSeen = false;
  let message: string | undefined;
  let messageSeen = false;
  const positional: string[] = [];
  for (let index = 0; index < rawArgs.length; index++) {
    const arg = rawArgs[index] as string;
    if (arg === "--timeout") {
      if (timeoutSeen || index + 1 >= rawArgs.length) usage("--timeout needs one positive number of seconds.");
      timeoutSeen = true;
      const value = rawArgs[++index] as string;
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !(Number(value) > 0 && Number(value) <= 3600))
        usage("--timeout must be a positive number of seconds, at most 3600.");
      timeout = Number(value);
    } else if (arg.startsWith("--timeout=")) {
      if (timeoutSeen) usage("--timeout given more than once.");
      timeoutSeen = true;
      const value = arg.slice("--timeout=".length);
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !(Number(value) > 0 && Number(value) <= 3600))
        usage("--timeout must be a positive number of seconds, at most 3600.");
      timeout = Number(value);
    } else if (arg === "--message") {
      if (messageSeen || index + 1 >= rawArgs.length) usage("--message needs one non-empty string.");
      messageSeen = true;
      const value = rawArgs[++index] as string;
      if (!value) usage("--message must not be empty.");
      message = value;
    } else if (arg.startsWith("--message=")) {
      if (messageSeen) usage("--message given more than once.");
      messageSeen = true;
      const value = arg.slice("--message=".length);
      if (!value) usage("--message must not be empty.");
      message = value;
    } else if (arg.startsWith("--")) {
      usage(`Unknown option ${JSON.stringify(arg)}.`);
    } else positional.push(arg);
  }
  const [command, url, roomText, ...rest] = positional;
  if (!command || (command !== "upload" && command !== "download")) usage("Command must be upload or download.");
  if (!url || !/^http:\/\/127\.0\.0\.1:[0-9]+\/mcp$/.test(url)) usage("MCP URL must be http://127.0.0.1:<port>/mcp.");
  if (!roomText || !/^[1-9][0-9]*$/.test(roomText) || !Number.isSafeInteger(Number(roomText)))
    usage("ROOM must be a positive room number.");
  const room = Number(roomText);
  const client = createClient(url, timeout);
  let summary: string;
  if (command === "upload") {
    if (rest.length !== 1 && rest.length !== 2) usage("upload takes LOCAL_FILE and an optional NAME.");
    summary = await upload(room, rest[0] as string, rest[1], message, client);
  } else {
    if (messageSeen) usage("--message is only for upload.");
    if (rest.length !== 2) usage("download takes REMOTE_PATH and LOCAL_DEST.");
    summary = await download(room, rest[0] as string, rest[1] as string, client);
  }
  console.log(concise(summary, 2000));
}

try {
  await main();
} catch (error) {
  console.error(`sandbox-copy: ${concise(messageOf(error), 1100)}`);
  process.exitCode = interruptCode ?? 1;
}
