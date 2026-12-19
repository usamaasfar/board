import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Template } from "../../config/schema.ts";
import type { Changes, SandboxPath } from "../../shared/sandbox.ts";
import { exportBranch, mergeBundle, seedClone, setAuthor } from "./clones.ts";
import { connectExecution } from "./execution.ts";
import {
  changesOutput,
  changesScript,
  type FileStat,
  type Frame,
  folderPath,
  frame,
  inspectablePath,
  listOutput,
  listScript,
  readOutput,
  readScript,
  statOutput,
  statScript,
} from "./files.ts";
import { checkBranch, type Identity, type Repository, type RoomBase } from "./repository.ts";
import type { Vm } from "./vm.ts";

const IDLE = 5 * 60_000;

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

/** What the overview shows of a room's sandbox: its VM. */
export type SandboxState = { sandbox: "running" | "idle" | "none" };

/** The room's stored lifecycle state and whether its latest close is still underway. */
export type RoomState = { state: "open" | "closed" | "expired"; closing: boolean };

/**
 * A clone and a VM for each room. A room's VM starts when its tools first need it or when its files or changes are
 * inspected, and stops after five idle minutes. Its clone stays until the room's sandbox is removed.
 */
export class Sandboxes {
  private readonly connections = new Map<number, ReturnType<typeof connectExecution>>();
  private readonly idle = new Map<number, Timer>();
  /** Stops under way, so a new start waits for them instead of racing the VM's stop. */
  private readonly stopping = new Map<number, Promise<void>>();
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
    /** Reads the room's pinned base, null only for rooms made before bases were recorded. */
    private readonly roomBase: (room: number) => Promise<RoomBase | null>,
    /** Reads the room's lifecycle, so inspection never recreates an expired sandbox or undoes a close. */
    private readonly roomState: (room: number) => Promise<RoomState> = async () => ({
      state: "open",
      closing: false,
    }),
  ) {}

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
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    while (this.stopping.has(room)) {
      await untilAborted(this.stopping.get(room) as Promise<void>, signal);
      signal?.throwIfAborted();
    }
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    let connection = this.connections.get(room);
    if (!connection) {
      signal?.throwIfAborted();
      connection = this.connect(room);
      this.connections.set(room, connection);
      connection.catch(() => this.connections.delete(room));
    }
    this.restartIdle(room);
    const { env } = await untilAborted(connection, signal);
    return env;
  }

  /** Tells the sandboxes how to ask whether a room still has work: its VM is never stopped for idleness while it does. */
  keepWhileBusy(busy: (room: number) => Promise<boolean>): void {
    this.busy = busy;
  }

  /** What the overview shows of the room's sandbox. Never starts its VM. */
  state(room: number): SandboxState {
    const running = this.up.has(room) && !this.stopping.has(room);
    const sandbox = running ? "running" : existsSync(join(this.clone(room), ".git")) ? "idle" : "none";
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
   * The room's work now against its pinned base, read directly in its VM, and one changed file's patch and text when
   * `path` is given. Includes committed and fresh uncommitted work and new files. Starts the VM if idle.
   */
  async changes(room: number, path?: string, signal?: AbortSignal): Promise<Changes> {
    return this.inspect(room, signal, async () => {
      const recorded = (
        await Bun.file(this.base(room))
          .text()
          .catch(() => "")
      ).trim();
      const base = recorded || ((await this.roomBase(room))?.commit.trim() ?? "");
      if (!base) throw new Error(`Room #${room}'s sandbox has no pinned base.`);
      const output = frame();
      const { diff, patch } = changesOutput(
        await this.run(room, changesScript(base, path ?? "", output), signal),
        output,
      );
      if (path === undefined || !diff.files.some((file) => file.path === path)) return { base, diff };
      const read = await this.readFile(room, path, signal);
      const text = read.kind === "file" ? read.text : undefined;
      return { base, diff, file: { patch, ...(text !== undefined && { text }) } };
    });
  }

  /** Stops the room's VM. Its clone stays, and the next tool call or inspection starts the VM again. */
  async stop(room: number): Promise<void> {
    this.generations.set(room, (this.generations.get(room) ?? 0) + 1);
    clearTimeout(this.idle.get(room));
    this.idle.delete(room);
    const previous = this.stopping.get(room) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(() => this.stopRoom(room));
    let done: Promise<void>;
    done = current.finally(() => {
      if (this.stopping.get(room) === done) this.stopping.delete(room);
    });
    this.stopping.set(room, done);
    await done;
  }

  private async stopRoom(room: number): Promise<void> {
    const connection = this.connections.get(room);
    this.connections.delete(room);
    await (await connection?.catch(() => undefined))?.close();
    await this.vm.stop(this.name(room));
    this.up.delete(room);
    this.changed();
  }

  /** Merges a repository branch into the room's branch. Returns what Git reported. */
  async pull(room: number, branch: string): Promise<string> {
    checkBranch(branch);
    await this.env(room);
    return this.viaBundle(room, async (bundle) => {
      await this.repository.bundle(bundle, branch);
      return mergeBundle(this.vm, this.name(room), bundle, branch);
    });
  }

  /** Puts the room's branch on a repository branch, `to`, which defaults to the room's own branch name. */
  async push(room: number, to = this.branch(room)): Promise<string> {
    checkBranch(to);
    await this.env(room);
    return this.viaBundle(room, async (bundle) => {
      await exportBranch(this.vm, this.name(room), this.branch(room), bundle);
      await this.repository.receive(bundle, this.branch(room), to);
      return `Room #${room}'s work is on ${to}.`;
    });
  }

  /** Deletes the room's VM and clone. */
  async remove(room: number): Promise<void> {
    this.removed.add(room);
    await this.stop(room);
    await this.vm.remove(this.name(room));
    await rm(this.clone(room), { recursive: true, force: true });
    await rm(this.base(room), { force: true });
    this.changed();
  }

  /** Stops every VM this process started, including stops already under way. */
  async close(): Promise<void> {
    while (this.connections.size || this.stopping.size) {
      const pending = [...this.stopping.values()];
      const rooms = [...this.connections.keys()].filter((room) => !this.stopping.has(room));
      await Promise.all([...pending, ...rooms.map((room) => this.stop(room))]);
    }
  }

  private async connect(room: number) {
    const name = this.name(room);
    const clone = this.clone(room);
    const template = this.template();
    const base = await this.roomBase(room);
    const cloned = existsSync(join(clone, ".git"));
    const seeded = cloned && (!base || existsSync(this.base(room)));
    if (cloned && !seeded) {
      // The pin's checkout or setup didn't finish. Don't reuse the partial clone.
      await this.vm.stop(name);
      await rm(clone, { recursive: true, force: true });
    }
    if (!seeded) await rm(this.base(room), { force: true });
    await mkdir(clone, { recursive: true });
    await this.vm.start(name, template, clone);
    if (seeded) {
      // A room made before the author changed commits as the current one.
      await setAuthor(this.vm, name, this.author);
    } else {
      const bundle = join(this.directory, `room-${room}.bundle`);
      try {
        // Keep HEAD seeding for legacy rooms that never started.
        await this.repository.bundle(bundle, base ? `refs/heads/${base.branch}` : "HEAD");
        await Bun.write(
          this.base(room),
          await seedClone(this.vm, name, bundle, this.branch(room), template, this.author, base),
        );
      } finally {
        await rm(bundle, { force: true });
      }
    }
    const connection = await connectExecution(this.vm, name);
    this.up.add(room);
    this.changed();
    return connection;
  }

  /** Runs a read in the room's VM, guarding closed, expired and overlapping lifecycle changes. */
  private async inspect<T>(room: number, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    if (this.removed.has(room)) throw new Error(`Room #${room} is over: its sandbox was removed.`);
    const generation = this.generations.get(room) ?? 0;
    const before = await this.roomState(room);
    if (before.state === "expired") throw new Error(`Room #${room} is over: its sandbox was removed.`);
    if (before.state === "closed" && before.closing) throw new Error(`Room #${room} is closing.`);
    if (before.state === "closed" && this.state(room).sandbox === "none") throw new Error(`#${room} has no sandbox.`);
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

  private restartIdle(room: number): void {
    clearTimeout(this.idle.get(room));
    this.idle.set(
      room,
      setTimeout(async () => {
        // Quiet for five minutes isn't idle while a manager or worker is still working: look again later.
        if (await this.busy(room).catch(() => true)) this.restartIdle(room);
        else await this.stop(room);
      }, IDLE),
    );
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
