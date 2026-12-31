import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutionEnv, FileChange as WatchChange, WatchTarget } from "@earendil-works/pi-durable/env";
import type { Template } from "../../config/schema.ts";
import {
  type Changes,
  type ChangesState,
  type FileDiff,
  type FilePatch,
  sameFileChange,
  type SandboxPath,
} from "../../shared/sandbox.ts";
import { exportBranch, mergeBundle, seedClone, seedRoom, setAuthor } from "./clones.ts";
import { connectExecution } from "./execution.ts";
import {
  addressablePath,
  changesOutput,
  changesScript,
  type CopyDownloadResult,
  downloadAddress,
  downloadScript,
  type FileStat,
  folderPath,
  type Frame,
  frame,
  imageExtension,
  inspectablePath,
  listOutput,
  listScript,
  MAX_COPY_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_BYTES,
  parseDownloadContainer,
  patchOutput,
  patchScript,
  placeOutput,
  placeScript,
  probeOutput,
  probeScript,
  quote,
  readOutput,
  readScript,
  splitFilename,
  statOutput,
  statScript,
} from "./files.ts";
import { checkBranch, type Identity, type Repository, type RoomBase, type RoomSeed } from "./repository.ts";
import type { Vm } from "./vm.ts";

const IDLE = 5 * 60_000;
/** Watcher bursts quiet for this long recompute once, up to a one-second cap from the first event. */
const WATCH_QUIET_MS = 200;
const WATCH_MAX_DELAY_MS = 1000;

/** What the in-VM watcher covers: tracked/untracked work, plus only the Git metadata that can change a diff. */
const WATCH_TARGETS: readonly WatchTarget[] = [
  { path: "/work", recursive: true, exclude: { hidden: false, names: [".git", "node_modules"] } },
  { path: "/work/.git", recursive: false },
  { path: "/work/.git/refs", recursive: true },
];

type WatchHandle = { stop: () => Promise<void> };
type WatchOutcome = { kind: "state"; state: ChangesState } | { kind: "error"; error: Error } | { kind: "done" };

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

/** One subscriber's queue of live changes states, errors and end. */
class WatchSubscription {
  readonly events: WatchOutcome[] = [];
  waitingForFresh = true;
  closed = false;
  private wake?: () => void;

  push(event: WatchOutcome): void {
    if (this.closed) return;
    this.events.push(event);
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  async next(signal?: AbortSignal): Promise<WatchOutcome> {
    for (;;) {
      const event = this.events.shift();
      if (event) return event;
      if (this.closed || signal?.aborted) return { kind: "done" };
      await new Promise<void>((resolve) => {
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          this.wake = undefined;
          signal?.removeEventListener("abort", settle);
          resolve();
        };
        this.wake = settle;
        signal?.addEventListener("abort", settle, { once: true });
      });
    }
  }

  close(): void {
    this.closed = true;
    this.events.length = 0;
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}

type ObservationHost = {
  /** Reads one fresh summary through the existing room changes path. */
  read(signal: AbortSignal): Promise<Changes>;
  /** Starts/reuses the VM and opens the watcher before the first summary read. */
  watch(onChange: (change: WatchChange) => void, signal: AbortSignal): Promise<WatchHandle>;
  dispose(): void;
};

/**
 * One room's shared live changes observation: a single in-VM watcher, serialized summary recomputes and every subscriber's
 * own fresh initial revision. It runs while at least one subscriber holds the room; no state outlives the last one.
 */
class RoomObservation {
  readonly subscribers = new Set<WatchSubscription>();
  private readonly controller = new AbortController();
  private watcher?: WatchHandle;
  private state?: ChangesState;
  private sequence = 0;
  private closed = false;
  private ready = false;
  private dirty = false;
  private fresh = false;
  private immediate = false;
  private batchStart?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private shutdownPromise?: Promise<void>;

  constructor(
    private readonly id: string,
    private readonly host: ObservationHost,
  ) {}

  get current(): ChangesState | undefined {
    return this.state;
  }

  async start(): Promise<void> {
    try {
      const watcher = await this.host.watch((change) => this.onChange(change), this.controller.signal);
      if (this.closed) {
        await watcher.stop().catch(() => {});
        return;
      }
      this.watcher = watcher;
      this.ready = true;
      if (this.dirty || this.fresh || this.immediate) this.schedule(this.fresh || this.immediate);
    } catch (error) {
      if (this.closed) return;
      void this.shutdown(asError(error));
    }
  }

  addSubscriber(): WatchSubscription {
    const subscriber = new WatchSubscription();
    this.subscribers.add(subscriber);
    this.fresh = true;
    this.dirty = true;
    if (this.ready) this.schedule(true);
    return subscriber;
  }

  removeSubscriber(subscriber: WatchSubscription): void {
    this.subscribers.delete(subscriber);
  }

  /** Forces a recompute, used when a lazy patch read sees a summary entry that no longer matches. */
  invalidate(immediate = false): void {
    if (this.closed) return;
    this.dirty = true;
    if (immediate) this.immediate = true;
    if (this.ready) this.schedule(immediate || this.immediate);
  }

  private onChange(change: WatchChange): void {
    if (this.closed) return;
    if (change.kind === "failed") {
      void this.shutdown(new Error(`Change watcher failed: ${change.error.message}`));
      return;
    }
    this.dirty = true;
    if (change.kind === "overflow") this.immediate = true;
    if (!this.ready) return;
    this.batchStart ??= Date.now();
    this.schedule(this.immediate);
  }

  private schedule(immediate = false): void {
    if (this.closed || !this.ready || this.running) return;
    if (immediate || this.immediate || this.fresh) {
      this.startRun();
      return;
    }
    if (!this.dirty) return;
    const now = Date.now();
    this.batchStart ??= now;
    const due = Math.min(now + WATCH_QUIET_MS, this.batchStart + WATCH_MAX_DELAY_MS);
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        if (!this.running) this.startRun();
      },
      Math.max(0, due - now),
    );
  }

  private startRun(): void {
    if (this.closed || this.running) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dirty = false;
    this.fresh = false;
    this.immediate = false;
    this.batchStart = undefined;
    // Subscribers present when this recompute starts receive it; anyone joining during it waits for the next one.
    for (const subscriber of this.subscribers) subscriber.waitingForFresh = false;
    const run = this.compute();
    this.running = run;
    void run.finally(() => {
      if (this.running === run) this.running = undefined;
      if (this.closed) return;
      if (this.dirty || this.fresh || this.immediate) this.schedule(this.fresh || this.immediate);
    });
  }

  private async compute(): Promise<void> {
    try {
      const read = await this.host.read(this.controller.signal);
      if (this.closed) return;
      this.sequence++;
      const state: ChangesState = { revision: `${this.id}:${this.sequence}`, base: read.base, diff: read.diff };
      this.state = state;
      for (const subscriber of this.subscribers) {
        if (!subscriber.waitingForFresh) subscriber.push({ kind: "state", state });
      }
    } catch (error) {
      if (this.closed) return;
      void this.shutdown(asError(error));
    }
  }

  /** Stops watching and fails (or ends) subscribers; safe while the initial read is still in flight. */
  shutdown(error?: Error): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.controller.abort();
    this.host.dispose();
    const watcher = this.watcher;
    this.watcher = undefined;
    this.shutdownPromise = (async () => {
      if (watcher) await watcher.stop().catch(() => {});
    })();
    const outcome: WatchOutcome = error ? { kind: "error", error } : { kind: "done" };
    for (const subscriber of this.subscribers) subscriber.push(outcome);
    return this.shutdownPromise;
  }
}

/** `promise`, or a rejection on `signal`'s abort; the promise's own result or error is still handled. */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason instanceof Error ? signal.reason : new Error("Aborted."));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

type SandboxConnection = Awaited<ReturnType<typeof connectExecution>>;

/** One attempt to bring a room's sandbox up, cancellable by stop/close/remove without waiting for its VM start. */
type ConnectionAttempt = {
  promise: Promise<SandboxConnection>;
  cancel: (error: Error) => void;
  /** Set once the pi-env connection is ready; a pending attempt owns no connection yet. */
  connection?: SandboxConnection;
};

/** What the overview shows of a room's sandbox: its VM. */
export type SandboxState = { sandbox: "running" | "idle" | "none" };

/** The room's stored lifecycle state and whether its latest close is still underway. */
export type RoomState = { state: "open" | "closed" | "expired"; closing: boolean; legacyUnpinned?: boolean };

/** A file a coding agent sends into its room's file area: a bare name and its bytes. */
export type UploadFile = { filename: string; data: Uint8Array };

/** One file read from a room's sandbox: its text, or an image's base64 bytes and MIME type. */
export type SandboxRead =
  { kind: "text"; text: string; size: number } | { kind: "image"; data: string; mimeType: string; size: number };

/**
 * A clone and a VM for each room. A room's VM starts when its tools first need it or when its files or changes are
 * inspected, and stops after five idle minutes. Its clone stays until the room's sandbox is removed.
 */
export class Sandboxes {
  private readonly connections = new Map<number, ConnectionAttempt>();
  /** Set by close(), so no new VM starts while the Board is shutting down. */
  private closed = false;
  /** Scoped holds that keep an observed room's VM up past the idle timer until they are released. */
  private readonly holds = new Map<number, number>();
  /** One live changes hub per observed room, while at least one subscriber watches it. */
  private readonly watches = new Map<number, RoomObservation>();
  private observationCounter = 0;
  private readRevisionCounter = 0;
  private readonly idle = new Map<number, Timer>();
  /** Stops under way, so a new start waits for them instead of racing the VM's stop. */
  private readonly stopping = new Map<number, Promise<void>>();
  /** Bundle transfers run one at a time per room, so their VM and host bundle paths cannot overlap. */
  private readonly transfers = new Map<number, Promise<void>>();
  /** Rooms whose VM runs. */
  private readonly up = new Set<number>();
  /** Changes whenever a room's VM is stopped or removed, so an overlapping inspection can't revive it. */
  private readonly generations = new Map<number, number>();
  /** Rooms whose sandbox was removed; never recreated. */
  private readonly removed = new Set<number>();
  private readonly listeners = new Set<() => void>();
  private busy: (room: number) => Promise<boolean> = async () => false;

  constructor(
    private readonly vm: Vm,
    private readonly repository: Repository,
    /** Where each room's clone lives on the host. */
    private readonly directory: string,
    /** Read when a VM is created, so a reload applies to the next one. */
    private readonly template: () => Template,
    /** The Board's name: in every VM and branch name, so Boards don't meet. */
    private readonly board: string,
    /** Who the rooms' commits are by: the developer's Git identity, read when the Board starts, or Board's. */
    readonly author: Identity,
    /** Reads the durable pins, retaining the legacy startup path for rooms with no seed. */
    private readonly pins: (room: number) => Promise<{ base: RoomBase | null; seed: RoomSeed | null }>,
    /** Reads the room's lifecycle, so inspection never recreates an expired sandbox or undoes a close. */
    private readonly roomState: (room: number) => Promise<RoomState> = async () => ({
      state: "open",
      closing: false,
    }),
  ) {}

  /** Prepares a private seed before admitting the room. */
  async prepare(branch?: string, signal?: AbortSignal) {
    const id = randomUUID();
    const file = this.seedFile(id);
    await mkdir(join(this.directory, "seeds"), { recursive: true, mode: 0o700 });
    try {
      return await this.repository.seed(file, id, branch, signal);
    } catch (error) {
      await this.discardSeed(id);
      throw error;
    }
  }

  async discardSeed(id: string): Promise<void> {
    await rm(this.seedFile(id), { force: true });
  }

  /** At Board open, remove interrupted preparations left by the last process. */
  async reapSeeds(known: ReadonlySet<string>): Promise<void> {
    const directory = join(this.directory, "seeds");
    const entries = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const entry of entries) {
      const [, id, preparing] = /^([\da-f-]{36})\.bundle(-[a-zA-Z0-9]+)?$/.exec(entry) ?? [];
      if (id && (preparing || !known.has(id))) await rm(join(directory, entry), { recursive: true, force: true });
    }
  }

  private seedFile(id: string): string {
    return join(this.directory, "seeds", `${id}.bundle`);
  }

  /** The room's execution environment: starts its VM, and clones the repository into it the first time. */
  async env(room: number, signal?: AbortSignal): Promise<ExecutionEnv> {
    return this.start(room, signal);
  }

  /**
   * Brings the room's sandbox up and resolves when it's ready. With `signal`, stops waiting when the caller is aborted;
   * the VM work itself finishes, and the next call joins it.
   */
  async start(room: number, signal?: AbortSignal): Promise<ExecutionEnv> {
    signal?.throwIfAborted();
    if (this.closed) throw new Error("The Board is closing.");
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    while (this.stopping.has(room)) {
      await untilAborted(this.stopping.get(room) as Promise<void>, signal);
      signal?.throwIfAborted();
      if (this.closed) throw new Error("The Board is closing.");
    }
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    if (this.closed) throw new Error("The Board is closing.");
    let attempt = this.connections.get(room);
    if (!attempt) {
      signal?.throwIfAborted();
      attempt = this.connectAttempt(room);
      this.connections.set(room, attempt);
    }
    this.restartIdle(room);
    const { env } = await untilAborted(attempt.promise, signal);
    return env;
  }

  /** Tells the sandboxes how to ask whether a room still has work: its VM is never stopped for idleness while it does. */
  keepWhileBusy(busy: (room: number) => Promise<boolean>): void {
    this.busy = busy;
  }

  /**
   * Keeps the room's VM up while the returned release has not been called. Scoped to one observer; releasing the last
   * hold restores normal idle policy from that moment. Explicit stop/close/remove still win.
   */
  hold(room: number): () => void {
    this.holds.set(room, (this.holds.get(room) ?? 0) + 1);
    clearTimeout(this.idle.get(room));
    this.idle.delete(room);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = this.holds.get(room) ?? 0;
      if (count <= 1) this.holds.delete(room);
      else this.holds.set(room, count - 1);
      if (count <= 1 && !this.removed.has(room) && !this.stopping.has(room) && this.up.has(room)) {
        this.restartIdle(room);
      }
    };
  }

  /** What the overview shows of the room's sandbox. Never starts its VM. */
  state(room: number, legacyUnpinned = false): SandboxState {
    const running = this.up.has(room) && !this.stopping.has(room);
    const retained = existsSync(this.clone(room)) && (legacyUnpinned || existsSync(this.base(room)));
    const sandbox = running ? "running" : retained ? "idle" : "none";
    return { sandbox };
  }

  /** Calls `listener` whenever a sandbox's VM state changes; returns how to stop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A folder or file of the room's clone, read directly in its VM. Starts the VM if idle. */
  async files(room: number, path: string, signal?: AbortSignal): Promise<SandboxPath> {
    if (!inspectablePath(path)) return { kind: "missing", reason: `No file or folder "${path}" in this sandbox.` };
    return this.inspect(room, signal, async () => {
      const output = frame();
      const listed = listOutput(await this.run(room, listScript(path, output), signal), output);
      if (path && listed.includes(path)) return this.readFile(room, path, signal);
      if (path && !listed.length) return { kind: "missing", reason: `No file or folder "${path}" in this sandbox.` };
      const direct = listed.filter((file) => {
        const rest = path ? file.slice(path.length + 1) : file;
        return rest && !rest.includes("/");
      });
      const stats = direct.length ? await this.stats(room, direct, signal) : new Map<string, FileStat>();
      return folderPath(listed, path, stats);
    });
  }

  /**
   * Reads one file from the room's sandbox, starting its VM if idle: text within MAX_TEXT_BYTES, or an image's bytes
   * within MAX_IMAGE_BYTES base64-encoded. Only the canonical path the VM probe reports is read or downloaded.
   */
  async read(room: number, path: string, signal?: AbortSignal): Promise<SandboxRead> {
    const { root, relative } = addressablePath(path);
    const image = imageExtension(path);
    return this.inspect(room, signal, async () => {
      const output = frame();
      const probed = probeOutput(
        await this.run(room, probeScript(root, relative, output, image === undefined), signal),
        output,
      );
      if (probed.kind === "missing") throw new Error(`No file at ${JSON.stringify(path)} in this sandbox.`);
      if (probed.kind === "directory") throw new Error(`${JSON.stringify(path)} is a directory, not a file.`);
      if (probed.kind === "link")
        throw new Error(`${JSON.stringify(path)} is a symbolic link; read the target path instead.`);
      if (probed.kind === "outside")
        throw new Error(`${JSON.stringify(path)} resolves outside /work and the room's file area.`);
      if (probed.kind === "large")
        throw new Error(
          `${JSON.stringify(path)} is ${probed.size} bytes; text files over ${MAX_TEXT_BYTES} bytes are too large to read.`,
        );
      if (image !== undefined) {
        if (probed.size > MAX_IMAGE_BYTES)
          throw new Error(
            `${JSON.stringify(path)} is ${probed.size} bytes; images over ${MAX_IMAGE_BYTES} bytes are too large to read.`,
          );
        const hostFile = join(tmpdir(), `board-read-${randomUUID()}`);
        try {
          // Download to a non-existent path: the VM copy may refuse an existing destination.
          await untilAborted(this.vm.download(this.name(room), probed.canonical, hostFile), signal);
          await chmod(hostFile, 0o600).catch(() => {});
          const bytes = await readFile(hostFile);
          if (bytes.length > MAX_IMAGE_BYTES)
            throw new Error(
              `${JSON.stringify(path)} is ${bytes.length} bytes; images over ${MAX_IMAGE_BYTES} bytes are too large to read.`,
            );
          return {
            kind: "image",
            data: bytes.toString("base64"),
            mimeType: image === "jpg" ? "image/jpeg" : `image/${image}`,
            size: bytes.length,
          };
        } finally {
          await rm(hostFile, { force: true });
        }
      }
      const text = probed.text ?? "";
      if (text.includes("\0")) throw new Error(`${JSON.stringify(path)} is binary, not supported.`);
      return { kind: "text", text, size: probed.size };
    });
  }

  /**
   * The room's work now against its pinned base, read directly in its VM, and one changed file's patch and text when
   * `path` is given. Includes committed and fresh uncommitted work and new files. Starts the VM if idle.
   */
  async changes(room: number, path?: string, signal?: AbortSignal): Promise<Changes> {
    return this.inspect(room, signal, async () => {
      const { base, branchComparison } = await this.comparison(room);
      const output = frame();
      const { diff, patch } = changesOutput(
        await this.run(room, changesScript(base, path ?? "", output, branchComparison), signal),
        output,
      );
      if (path === undefined || !diff.files.some((file) => file.path === path)) return { base, diff };
      return { base, diff, file: await this.fileDiff(room, path, patch, signal) };
    });
  }

  /**
   * Live changes for an explicit room view. An open room shares one in-VM watcher with other viewers and yields a fresh
   * initial revision, then revisions after coalesced invalidations; a closed retained room yields one fresh snapshot
   * and ends without a watcher. The generator stops watching and releases its VM hold when aborted or ended.
   */
  async *watchChanges(room: number, signal?: AbortSignal): AsyncGenerator<ChangesState> {
    signal?.throwIfAborted();
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    const before = await untilAborted(this.roomState(room), signal);
    signal?.throwIfAborted();
    if (before.state === "expired" || this.removed.has(room))
      throw new Error(`Room #${room} is over: its sandbox was removed.`);
    if (before.closing) throw new Error(`Room #${room} is closing.`);
    if (before.state === "closed") {
      if (this.state(room, before.legacyUnpinned).sandbox === "none") throw new Error(`#${room} has no sandbox.`);
      const read = await this.changes(room, undefined, signal);
      yield { revision: this.readRevision(), base: read.base, diff: read.diff };
      return;
    }
    const releaseHold = this.hold(room);
    const observation = this.observe(room);
    const subscriber = observation.addSubscriber();
    try {
      for (;;) {
        const outcome = await subscriber.next(signal);
        if (outcome.kind === "error") throw outcome.error;
        if (outcome.kind === "done") return;
        yield outcome.state;
      }
    } finally {
      subscriber.close();
      observation.removeSubscriber(subscriber);
      if (observation.subscribers.size === 0) {
        if (this.watches.get(room) === observation) this.watches.delete(room);
        await observation.shutdown();
      }
      releaseHold();
    }
  }

  /**
   * One changed file's patch read lazily from its VM, validated against the active observation's summary entry when
   * there is one. Does not run the room-wide diff or update any cache; returns `stale` when the entry no longer matches
   * (forcing the observation dirty so a fresh revision follows).
   */
  async readFilePatch(room: number, path: string, signal?: AbortSignal): Promise<FilePatch> {
    if (!path || !inspectablePath(path)) return { status: "stale" };
    return this.inspect(room, signal, async () => {
      const observation = this.watches.get(room);
      if (observation) {
        const live = observation.current;
        if (!live?.diff.files.some((file) => file.path === path)) return { status: "stale" };
      }
      const { base, branchComparison } = await this.comparison(room);
      const output = frame();
      const reading = patchOutput(
        await this.run(room, patchScript(base, path, output, branchComparison), signal),
        output,
        path,
      );
      if (!reading) {
        if (this.watches.get(room)?.current?.diff.files.some((file) => file.path === path))
          this.watches.get(room)?.invalidate(true);
        return { status: "stale" };
      }
      const watched = this.watches.get(room);
      if (watched) {
        const live = watched.current;
        const entry = live?.diff.files.find((file) => file.path === path);
        if (!live || !entry || !sameFileChange(entry, reading.change)) {
          watched.invalidate(true);
          return { status: "stale" };
        }
      }
      const file = await this.fileDiff(room, path, reading.patch, signal);
      const after = this.watches.get(room);
      if (after) {
        const live = after.current;
        const entry = live?.diff.files.find((file) => file.path === path);
        if (!live || !entry || !sameFileChange(entry, reading.change)) {
          after.invalidate(true);
          return { status: "stale" };
        }
        return { status: "ok", path, change: reading.change, file, revision: live.revision };
      }
      return { status: "ok", path, change: reading.change, file, revision: this.readRevision() };
    });
  }

  /** Stops the room's VM. Its clone stays, and the next tool call or inspection starts the VM again. */
  async stop(room: number): Promise<void> {
    this.generations.set(room, (this.generations.get(room) ?? 0) + 1);
    clearTimeout(this.idle.get(room));
    this.idle.delete(room);
    const previous = this.stopping.get(room) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(() => this.stopRoom(room));
    const done = current.finally(() => {
      if (this.stopping.get(room) === done) this.stopping.delete(room);
    });
    this.stopping.set(room, done);
    await done;
  }

  private async stopRoom(room: number): Promise<void> {
    const observation = this.watches.get(room);
    if (observation) {
      this.watches.delete(room);
      await observation.shutdown(new Error(`Room #${room}'s sandbox stopped.`));
    }
    const attempt = this.connections.get(room);
    this.connections.delete(room);
    attempt?.cancel(new Error(`Room #${room}'s sandbox stopped.`));
    const connection = attempt?.connection;
    if (attempt && !connection) {
      // A cancelled attempt that has not connected yet stops its own VM if it manages to start one; don't wait.
      this.up.delete(room);
      this.changed();
      return;
    }
    let failure: unknown;
    try {
      await connection?.close();
    } catch (error) {
      failure = error;
    }
    try {
      await this.vm.stop(this.name(room));
    } catch (error) {
      if (failure === undefined) failure = error;
    }
    this.up.delete(room);
    this.changed();
    if (failure !== undefined) throw failure;
  }

  /** Merges a repository branch into the room's branch. Returns what Git reported. */
  async pull(room: number, branch: string): Promise<string> {
    checkBranch(branch);
    return this.serializeTransfer(room, async () => {
      await this.env(room);
      return this.viaBundle(room, async (bundle) => {
        await this.repository.bundle(bundle, branch);
        return mergeBundle(this.vm, this.name(room), bundle, branch);
      });
    });
  }

  /**
   * Places files in the room's `/var/lib/board` area through unique 0600 host staging files and VM staging paths, and
   * returns their final sandbox paths. Collisions get the first free `name-2.ext`; staging is removed either way.
   */
  async upload(room: number, files: readonly UploadFile[]): Promise<string[]> {
    const name = this.name(room);
    const id = randomUUID();
    const staged: string[] = [];
    const remote: string[] = [];
    try {
      await mkdir(this.directory, { recursive: true });
      for (const [index, file] of files.entries()) {
        const hostFile = join(this.directory, `room-${room}-upload-${id}-${index}`);
        await writeFile(hostFile, file.data, { mode: 0o600, flag: "wx" });
        staged.push(hostFile);
        const vmFile = `/tmp/board-upload-${id}-${index}`;
        remote.push(vmFile);
        await this.vm.upload(name, hostFile, vmFile);
      }
      const output = frame();
      const placements = files.map(({ filename }, index) => ({
        staging: remote[index] ?? "",
        filename,
        ...splitFilename(filename),
      }));
      const placed = placeOutput(await this.run(room, placeScript(placements, output)), output);
      if (placed.length !== files.length) throw new Error("Unexpected output from the room's sandbox.");
      return placed;
    } catch (error) {
      if (remote.length) {
        const paths = remote.map((path) => quote(path)).join(" ");
        await this.vm.run(name, `rm -f -- ${paths}`).catch(() => {});
      }
      throw error;
    } finally {
      await Promise.all(staged.map((file) => rm(file, { force: true })));
    }
  }

  /**
   * Downloads one regular file or recursively one directory tree as JSON, without following links. The VM writes one
   * container into its temp file; the host downloads it once to a non-existent host temp, verifies its metadata and
   * bytes, and removes both temps in `finally`.
   */
  async downloadCopy(room: number, path: string, signal?: AbortSignal): Promise<CopyDownloadResult> {
    const { root, relative } = downloadAddress(path);
    return this.inspect(room, signal, async () => {
      const name = this.name(room);
      const id = randomUUID();
      const vmTemp = `/tmp/board-download-${id}`;
      const hostTemp = join(tmpdir(), `board-download-${id}`);
      let mayHaveVmTemp = false;
      try {
        mayHaveVmTemp = true;
        const output = await this.run(room, downloadScript(root, relative, vmTemp), signal);
        if (output.trim() !== "ok") throw new Error("Unexpected output from the room's sandbox.");
        await untilAborted(this.vm.download(name, vmTemp, hostTemp), signal);
        await chmod(hostTemp, 0o600).catch(() => {});
        const info = await stat(hostTemp);
        if (info.size > MAX_COPY_BYTES + 2 * 1024 * 1024)
          throw new Error(`Download for ${JSON.stringify(path)} is too large.`);
        const bytes = await readFile(hostTemp);
        let parsed: ReturnType<typeof parseDownloadContainer>;
        try {
          parsed = parseDownloadContainer(bytes);
        } catch (error) {
          throw new Error(
            `Invalid download for ${JSON.stringify(path)}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        }
        if (parsed.kind === "file")
          return {
            kind: "file",
            path,
            size: parsed.size,
            sha256: parsed.sha256,
            data: parsed.bytes.toString("base64"),
          };
        return {
          kind: "tree",
          path,
          files: parsed.files.map((file) => ({
            path: file.path,
            size: file.size,
            sha256: file.sha256,
            data: file.bytes.toString("base64"),
          })),
        };
      } finally {
        await rm(hostTemp, { force: true }).catch(() => {});
        if (mayHaveVmTemp) await this.vm.run(name, `rm -f -- ${quote(vmTemp)}`).catch(() => {});
      }
    });
  }

  /** Puts the room's branch on a repository branch, `to`, which defaults to the room's own branch name. */
  async push(room: number, to = this.branch(room)): Promise<string> {
    checkBranch(to);
    return this.serializeTransfer(room, async () => {
      await this.env(room);
      return this.viaBundle(room, async (bundle) => {
        await exportBranch(this.vm, this.name(room), this.branch(room), bundle);
        await this.repository.receive(bundle, this.branch(room), to);
        return `Room #${room}'s work is on ${to}.`;
      });
    });
  }

  /** Deletes the room's VM and clone. */
  async remove(room: number, seed?: RoomSeed | null): Promise<void> {
    this.removed.add(room);
    await this.stop(room);
    await this.vm.remove(this.name(room));
    await rm(this.clone(room), { recursive: true, force: true });
    await rm(this.base(room), { force: true });
    if (seed) await this.discardSeed(seed.id);
    this.changed();
  }

  /** Stops every VM this process started, including stops already under way, without waiting for pending starts. */
  async close(): Promise<void> {
    this.closed = true;
    while (this.connections.size || this.stopping.size) {
      const pending = [...this.stopping.values()];
      const rooms = [...this.connections.keys()].filter((room) => !this.stopping.has(room));
      await Promise.all([...pending, ...rooms.map((room) => this.stop(room))]);
    }
  }

  /** Starts one cancellable connection attempt; its promise rejects as soon as it is cancelled. */
  private connectAttempt(room: number): ConnectionAttempt {
    const controller = new AbortController();
    let rejectCancelled: (error: Error) => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      rejectCancelled = reject;
    });
    const attempt: ConnectionAttempt = {
      promise: Promise.resolve() as unknown as Promise<SandboxConnection>,
      cancel: (error) => {
        controller.abort(error);
        rejectCancelled(error);
      },
    };
    const work = this.connect(room, controller.signal, attempt);
    void work.catch(() => {});
    attempt.promise = Promise.race([work, cancelled]);
    // A failed or cancelled attempt no longer serves subsequent starts.
    attempt.promise.catch(() => {
      if (this.connections.get(room) === attempt) this.connections.delete(room);
    });
    return attempt;
  }

  /** Stops a failed or cancelled start's VM; a superseded attempt leaves the newer attempt's VM alone. */
  private async cleanUpStart(
    room: number,
    name: string,
    clone: string,
    attempt: ConnectionAttempt,
    seed: RoomSeed | null,
  ): Promise<void> {
    if (this.removed.has(room)) {
      await this.vm.remove(name).catch(() => {});
      await rm(clone, { recursive: true, force: true }).catch(() => {});
      await rm(this.base(room), { force: true }).catch(() => {});
      if (seed) await this.discardSeed(seed.id).catch(() => {});
      return;
    }
    const current = this.connections.get(room);
    if (current !== undefined && current !== attempt) return;
    await this.vm.stop(name).catch(() => {});
  }

  private async connect(room: number, signal: AbortSignal, attempt: ConnectionAttempt): Promise<SandboxConnection> {
    const name = this.name(room);
    const clone = this.clone(room);
    const template = this.template();
    const cancelled = () =>
      signal.reason instanceof Error ? signal.reason : new Error(`Room #${room}'s sandbox stopped.`);
    const check = () => {
      if (signal.aborted) throw cancelled();
      if (this.closed) throw new Error("The Board is closing.");
      if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    };
    check();
    const { base, seed } = await this.pins(room);
    let started = false;
    try {
      check();
      const retained = existsSync(clone);
      let seeded = retained && existsSync(this.base(room));
      if (retained && base && !seeded) {
        // The pin's checkout or setup didn't finish. Don't reuse the partial clone.
        await this.vm.stop(name);
        await rm(clone, { recursive: true, force: true });
      }
      if (!seeded) await rm(this.base(room), { force: true });
      await mkdir(clone, { recursive: true });
      check();
      await this.vm.start(name, template, clone);
      started = true;
      check();
      if (!base && !seeded && retained) {
        // The oldest retained rooms may predate the sidecar; only their VM checks the clone.
        seeded = (await this.vm.run(name, "if [ -e /work/.git ]; then echo seeded; fi")) === "seeded";
        check();
        if (!seeded && (await this.roomState(room)).state === "closed") {
          throw new Error(`#${room} has no sandbox.`);
        }
        check();
      }
      if (seeded) {
        // A room made before the author changed commits as the current one.
        await setAuthor(this.vm, name, this.author);
        check();
      } else if (seed && base) {
        await seedRoom(this.vm, name, this.seedFile(seed.id), this.branch(room), template, this.author, base, seed);
        check();
        await Bun.write(this.base(room), base.commit);
        check();
      } else {
        const bundle = join(this.directory, `room-${room}.bundle`);
        try {
          // Keep HEAD seeding for legacy rooms that never started.
          await this.repository.bundle(bundle, base ? `refs/heads/${base.branch}` : "HEAD");
          const commit = await seedClone(this.vm, name, bundle, this.branch(room), template, this.author, base);
          check();
          await Bun.write(this.base(room), commit);
          check();
        } finally {
          await rm(bundle, { force: true });
        }
      }
      if (seed) await this.discardSeed(seed.id).catch(() => {});
      check();
      const connection = await connectExecution(this.vm, name);
      if (signal.aborted || this.closed || this.removed.has(room)) {
        await connection.close().catch(() => {});
        check();
        throw cancelled();
      }
      attempt.connection = connection;
      this.up.add(room);
      this.changed();
      this.ensureIdle(room);
      return connection;
    } catch (error) {
      if (started || this.removed.has(room)) await this.cleanUpStart(room, name, clone, attempt, seed);
      throw error;
    }
  }

  /** Runs a read in the room's VM, guarding closed, expired and overlapping lifecycle changes. */
  private async inspect<T>(room: number, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    const generation = this.generations.get(room) ?? 0;
    const before = await this.roomState(room);
    if (before.state === "expired") throw new Error(`Room #${room} is over: its sandbox was removed.`);
    if (before.state === "closed" && before.closing) throw new Error(`Room #${room} is closing.`);
    if (before.state === "closed" && this.state(room, before.legacyUnpinned).sandbox === "none")
      throw new Error(`#${room} has no sandbox.`);
    if ((this.generations.get(room) ?? 0) !== generation || this.removed.has(room))
      throw new Error(`Room #${room}'s sandbox stopped.`);
    await this.start(room, signal);
    const verify = async () => {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Aborted.");
      const after = await this.roomState(room);
      const stopped = (this.generations.get(room) ?? 0) !== generation || this.removed.has(room);
      const expired = after.state === "expired" || this.removed.has(room);
      const closed = before.state === "open" && after.state === "closed";
      const closing = after.state === "closed" && after.closing;
      if (!stopped && !expired && !closed && !closing) return;
      if (expired) throw new Error(`Room #${room} is over: its sandbox was removed.`);
      if (closed) throw new Error(`Room #${room} closed.`);
      if (closing) throw new Error(`Room #${room} is closing.`);
      throw new Error(`Room #${room}'s sandbox stopped.`);
    };
    await verify();
    let value: T;
    try {
      value = await read();
    } catch (error) {
      await verify();
      throw error;
    }
    await verify();
    return value;
  }

  private async run(room: number, script: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    return untilAborted(this.vm.run(this.name(room), script), signal);
  }

  private async readFile(room: number, path: string, signal?: AbortSignal): Promise<SandboxPath> {
    if (!inspectablePath(path)) return { kind: "missing", reason: `${path} isn't in this sandbox now.` };
    const output = frame();
    const result = await this.run(room, readScript(path, output), signal);
    return readOutput(result, output, path);
  }

  private async stats(room: number, paths: string[], signal?: AbortSignal): Promise<Map<string, FileStat>> {
    const output: Frame = frame();
    return statOutput(await this.run(room, statScript(paths, output), signal), output);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private async viaBundle(room: number, move: (bundle: string) => Promise<string>): Promise<string> {
    const bundle = join(this.directory, `room-${room}-transfer.bundle`);
    try {
      return await move(bundle);
    } finally {
      await rm(bundle, { force: true });
    }
  }

  /** Runs one room's bundle transfer after any earlier one has settled. */
  private async serializeTransfer<T>(room: number, run: () => Promise<T>): Promise<T> {
    const previous = this.transfers.get(room) ?? Promise.resolve();
    const current = previous.then(run, run);
    const settled = current.then(
      () => {},
      () => {},
    );
    this.transfers.set(room, settled);
    try {
      return await current;
    } finally {
      if (this.transfers.get(room) === settled) this.transfers.delete(room);
    }
  }

  private async comparison(room: number): Promise<{ base: string; branchComparison: boolean }> {
    const { base: start, seed } = await this.pins(room);
    if (seed) return { base: seed.comparison.commit, branchComparison: true };
    const recorded = (
      await Bun.file(this.base(room))
        .text()
        .catch(() => "")
    ).trim();
    const base = recorded || (start?.commit.trim() ?? "");
    if (!base) throw new Error(`Room #${room}'s sandbox has no pinned base.`);
    return { base, branchComparison: false };
  }

  private async fileDiff(room: number, path: string, patch: string, signal?: AbortSignal): Promise<FileDiff> {
    const read = await this.readFile(room, path, signal);
    const text = read.kind === "file" ? read.text : undefined;
    return { patch, ...(text !== undefined && { text }) };
  }

  /** A fresh opaque token for a one-shot or watcherless observation; patch validation never treats it as a tally. */
  private readRevision(): string {
    return `read-${++this.readRevisionCounter}`;
  }

  private observe(room: number): RoomObservation {
    const existing = this.watches.get(room);
    if (existing) return existing;
    const observation = new RoomObservation(`watch-${++this.observationCounter}`, {
      read: (signal) => this.changes(room, undefined, signal),
      watch: (onChange, signal) => this.openRoomWatch(room, onChange, signal),
      dispose: () => {
        if (this.watches.get(room) === observation) this.watches.delete(room);
      },
    });
    this.watches.set(room, observation);
    void observation.start();
    return observation;
  }

  private async openRoomWatch(
    room: number,
    onChange: (change: WatchChange) => void,
    signal: AbortSignal,
  ): Promise<WatchHandle> {
    await this.start(room, signal);
    signal.throwIfAborted();
    const attempt = this.connections.get(room);
    if (!attempt || !this.up.has(room)) throw new Error(`Room #${room}'s sandbox stopped.`);
    const connection = await untilAborted(attempt.promise, signal);
    signal.throwIfAborted();
    if (this.connections.get(room) !== attempt || !this.up.has(room))
      throw new Error(`Room #${room}'s sandbox stopped.`);
    const watcher = await connection.watch(WATCH_TARGETS, onChange);
    if (signal.aborted) {
      await watcher.stop().catch(() => {});
      signal.throwIfAborted();
    }
    return watcher;
  }

  private ensureIdle(room: number): void {
    if (
      this.idle.has(room) ||
      (this.holds.get(room) ?? 0) > 0 ||
      this.removed.has(room) ||
      this.stopping.has(room) ||
      this.closed
    )
      return;
    this.restartIdle(room);
  }

  private restartIdle(room: number): void {
    clearTimeout(this.idle.get(room));
    this.idle.delete(room);
    if ((this.holds.get(room) ?? 0) > 0 || this.removed.has(room) || this.stopping.has(room) || this.closed) return;
    const timer = setTimeout(async () => {
      if (this.idle.get(room) !== timer) return;
      // Quiet for five minutes isn't idle while a manager or worker is still working: look again later.
      if (await this.busy(room).catch(() => true)) {
        if (this.idle.get(room) === timer) this.restartIdle(room);
        return;
      }
      // A hold, stop or restart during the busy check wins over this timer.
      if (this.idle.get(room) !== timer) return;
      if ((this.holds.get(room) ?? 0) > 0 || this.removed.has(room) || this.stopping.has(room) || this.closed) return;
      await this.stop(room);
    }, IDLE);
    this.idle.set(room, timer);
  }

  /** The room's branch in its clone. */
  branch(room: number): string {
    return `board/${this.board}/room-${room}`;
  }

  private name(room: number): string {
    return `${this.board}-room-${room}`;
  }

  private clone(room: number): string {
    return join(this.directory, `room-${room}`);
  }

  /** The commit the room started from: beside the clone, out of the VM's reach. */
  private base = (room: number) => join(this.directory, `room-${room}.base`);
}
