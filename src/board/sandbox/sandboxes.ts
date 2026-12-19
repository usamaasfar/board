import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Template } from "../../config/schema.ts";
import type { Diff, FileDiff, SandboxPath } from "../../shared/sandbox.ts";
import { observe } from "../observation.ts";
import { exportBranch, mergeBundle, seedClone, setAuthor } from "./clones.ts";
import { connectExecution } from "./execution.ts";
import { type Observation, observation, observeScript, readPath } from "./files.ts";
import { checkBranch, type Identity, type Repository, type RoomBase } from "./repository.ts";
import type { Vm } from "./vm.ts";

const IDLE = 5 * 60_000;
/** A room's work is reported once its tools have been quiet this long. */
const QUIET = 1500;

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

/** What the overview shows of a room's sandbox: its VM, and its work as last reported. */
export type SandboxState = { sandbox: "running" | "idle" | "none"; diff?: Diff };

/**
 * A clone and a VM for each room. A room's VM starts when its tools first need it and stops after five idle minutes.
 * Its clone stays until the room's sandbox is removed.
 */
export class Sandboxes {
  private readonly connections = new Map<number, ReturnType<typeof connectExecution>>();
  private readonly idle = new Map<number, Timer>();
  /** Rooms whose VM runs. */
  private readonly up = new Set<number>();
  private readonly reporting = new Map<number, Timer>();
  private readonly observations = new Map<number, Observation>();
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
    let connection = this.connections.get(room);
    if (!connection) {
      connection = this.connect(room);
      this.connections.set(room, connection);
      connection.catch(() => this.connections.delete(room));
    }
    this.restartIdle(room);
    const { env } = await untilAborted(connection, signal);
    if (this.up.has(room)) this.scheduleReport(room);
    return env;
  }

  /** Tells the sandboxes how to ask whether a room still has work: its VM is never stopped for idleness while it does. */
  keepWhileBusy(busy: (room: number) => Promise<boolean>): void {
    this.busy = busy;
  }

  /** What the overview shows of the room's sandbox. Never starts its VM. */
  state(room: number): SandboxState {
    const sandbox = this.up.has(room) ? "running" : existsSync(join(this.clone(room), ".git")) ? "idle" : "none";
    const diff = this.observations.get(room)?.diff;
    return { sandbox, ...(diff && { diff }) };
  }

  /** Calls `listener` whenever a sandbox's state or reported work changes; returns how to stop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A folder or file of the room's clone as its VM last reported it, then after each report. Never starts its VM. */
  files(room: number, path: string, signal: AbortSignal): AsyncGenerator<SandboxPath> {
    return this.follow(signal, async () => {
      if (this.state(room).sandbox === "none") return { kind: "missing", reason: `#${room} has no sandbox.` };
      const observed = await this.observed(room);
      if (!observed) return { kind: "missing", reason: "Its files show once its VM runs." };
      return readPath(this.clone(room), observed.files, path);
    });
  }

  /** One file's changes in the room's work, as `git diff` shows them, with its text, then after each report. */
  changes(room: number, path: string, signal: AbortSignal): AsyncGenerator<FileDiff> {
    return this.follow(signal, async () => {
      const observed = await this.observed(room);
      if (!observed) return { patch: "" };
      const file = await readPath(this.clone(room), observed.files, path);
      const text = file.kind === "file" ? file.text : undefined;
      return {
        patch: Object.hasOwn(observed.patches, path) ? (observed.patches[path] ?? "") : "",
        ...(text !== undefined && { text }),
      };
    });
  }

  /** The last report against the room's base, or one file's patch. Never starts the VM. */
  async diff(room: number, path?: string) {
    const observed = await this.observed(room);
    if (!observed) return { kind: "no-report" as const };
    if (path !== undefined) {
      if (!observed.diff.files.some((file) => file.path === path)) return { kind: "missing" as const };
      const patch = Object.hasOwn(observed.patches, path) ? observed.patches[path] : undefined;
      // Older reports may have lost the final patch's trailing bytes to VM output trimming.
      if (!patch?.endsWith("\n")) return { kind: "unavailable" as const };
      return { kind: "patch" as const, patch };
    }
    const base = (await Bun.file(this.base(room)).text()).trim();
    return { kind: "summary" as const, base, at: observed.at, diff: observed.diff };
  }

  /** Stops the room's VM. Its clone stays, and the next tool call starts the VM again. */
  async stop(room: number): Promise<void> {
    clearTimeout(this.idle.get(room));
    this.idle.delete(room);
    clearTimeout(this.reporting.get(room));
    this.reporting.delete(room);
    // Its last report is what the room shows while the VM is stopped.
    if (this.up.has(room)) await this.report(room);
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
      const merged = await mergeBundle(this.vm, this.name(room), bundle, branch);
      await this.report(room);
      return merged;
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
    await this.stop(room);
    await this.vm.remove(this.name(room));
    await rm(this.clone(room), { recursive: true, force: true });
    await rm(this.base(room), { force: true });
    await rm(this.reportFile(room), { force: true });
    this.observations.delete(room);
    this.changed();
  }

  /** Stops every VM this process started. */
  async close(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((room) => this.stop(room)));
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

  /** Has the room's VM report its work, and keeps the report beside the clone, where the VM can't write. */
  private async report(room: number): Promise<void> {
    const base = await Bun.file(this.base(room))
      .text()
      .catch(() => "");
    if (!this.up.has(room) || !base) return;
    try {
      const separator = `@@board-${randomUUID()}@@`;
      const observed = observation(
        await this.vm.run(this.name(room), observeScript(base.trim(), separator)),
        separator,
      );
      await Bun.write(this.reportFile(room), JSON.stringify(observed));
      this.observations.set(room, observed);
      this.changed();
    } catch (error) {
      console.error(`#${room}'s sandbox report: ${error instanceof Error ? error.message : error}`);
    }
  }

  private scheduleReport(room: number): void {
    clearTimeout(this.reporting.get(room));
    if (!this.up.has(room)) return;
    this.reporting.set(
      room,
      setTimeout(() => void this.report(room), QUIET),
    );
  }

  /** What the room's VM last reported, by this process or one before it. */
  private async observed(room: number): Promise<Observation | undefined> {
    const known = this.observations.get(room);
    if (known) return known;
    const file = Bun.file(this.reportFile(room));
    if (!(await file.exists())) return undefined;
    const kept: Observation = await file.json();
    this.observations.set(room, kept);
    return kept;
  }

  /** `read()` now, then after each change, each different value once. */
  private async *follow<T>(signal: AbortSignal, read: () => Promise<T>): AsyncGenerator<T> {
    let last: string | undefined;
    for await (const value of observe([(changed) => this.onChange(changed)], read, signal)) {
      const json = JSON.stringify(value);
      if (json === last) continue;
      last = json;
      yield value;
    }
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

  /** The commit the room started from, and the VM's last report: beside the clone, out of the VM's reach. */
  private base = (room: number) => join(this.directory, `room-${room}.base`);
  private reportFile = (room: number) => join(this.directory, `room-${room}.json`);
}
