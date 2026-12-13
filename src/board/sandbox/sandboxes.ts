import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ExecOutput, SandboxNotFoundError, Sandbox as Vm } from "microsandbox";
import type { Template } from "../../config/config.ts";
import type { RoomView } from "../../shared/overview.ts";
import type { SandboxPath } from "../../shared/sandbox.ts";
import { observe } from "../observation.ts";
import { BoardError, type Room } from "../state.ts";
import { SandboxEnv } from "./environment.ts";
import { branchDiff, branchPatch, OBSERVE, type Observation, observation, readPath } from "./files.ts";
import { bundle, commitId, commitOf, git, gitMaybe, isAncestor } from "./git.ts";

/** A VM with no command for this long stops; the next command starts it again. */
const IDLE_SECONDS = 5 * 60;
/** A room unused for this long gives its clone and VM back; its work stays on its branch in the repo. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;

/** What the overview shows of a room's sandbox. */
type SandboxState = Pick<RoomView, "sandbox" | "diff" | "observedAt">;

/**
 * Each room's sandbox: a clone of the repo on the room's branch, and a microVM with the clone mounted at the same
 * path. Made on first use, with the setup run once; stopped when idle; given back when the room closes or goes unused
 * for 14 days, its work kept on its branch in the repo. Reading one never makes a clone, starts a VM or changes Git
 * state.
 *
 * The clone is the VM's: Git that reads or changes it runs in the VM, and work leaves it as a bundle. What its VM last
 * reported of it is kept beside it, out of the VM's reach, so the room shows its work while its VM is stopped.
 */
export class Sandboxes {
  private readonly states = new Map<number, SandboxState>();
  private readonly listeners = new Set<() => void>();
  /** The VM of each room whose VM runs. */
  private readonly running = new Map<number, Vm>();
  private readonly observations = new Map<number, Observation>();
  private readonly observers = new Map<number, Set<() => void>>();
  private readonly ready = new Map<number, Promise<void>>();
  /** Operations that change a room's clone, one at a time per room. */
  private readonly locks = new Map<number, Promise<unknown>>();
  private readonly refreshing = new Map<number, Promise<void>>();
  private readonly prefix: string;
  /** Observations from before this are a previous process's: work since may not show. */
  private readonly started = Date.now();

  constructor(
    /** Where the clones live, a real path: the VM mounts it as is. */
    private readonly dir: string,
    /** The developer's repo. */
    private readonly cwd: string,
    /** The sandbox `board.yaml` has now: each VM boots from the one there is when it starts. */
    private readonly template: () => Template,
  ) {
    // VM names are global to the machine: tell Boards apart by where their clones live.
    this.prefix = `board-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`;
  }

  /** The room's sandbox as Pi Durable's execution environment. */
  env(room: Room): SandboxEnv {
    return new SandboxEnv(`room-${room.id}`, this.path(room), () => this.vm(room));
  }

  /** What the overview shows of the room's sandbox, as last worked out. */
  state(room: number): SandboxState {
    return this.states.get(room) ?? { sandbox: "none" };
  }

  /** Calls `listener` whenever a sandbox's state changes; returns how to stop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A folder or file of the room's clone, as its VM last reported it, then after each report. Never starts its VM. */
  files(room: Room, path: string, signal: AbortSignal): AsyncGenerator<SandboxPath> {
    return this.follow(room, signal, async () => {
      const observed = await this.observation(room);
      if (!this.hasClone(room)) return { kind: "missing", reason: `#${room.id} has no sandbox.` };
      if (!observed) return { kind: "missing", reason: `Its files show once its VM runs again.` };
      return readPath(this.path(room), observed.files, path);
    });
  }

  /** One file's changes in the room's work, as `git diff` shows them, then after each report. */
  changes(room: Room, path: string, signal: AbortSignal): AsyncGenerator<string> {
    return this.follow(room, signal, async () =>
      this.hasClone(room)
        ? ((await this.observation(room))?.patches[path] ?? "")
        : branchPatch(this.cwd, room.branch, room.base, path),
    );
  }

  /** Whether the room has a clone, ready for work. */
  private hasClone(room: Room): boolean {
    return existsSync(this.marker(room));
  }

  /** The room's VM, running, with its clone ready. */
  private async vm(room: Room): Promise<Vm> {
    await this.prepare(room);
    return this.boot(room);
  }

  /** Runs `work` alone among the operations that change the room's clone. */
  private exclusive<T>(room: Room, work: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(room.id) ?? Promise.resolve()).then(work);
    this.locks.set(
      room.id,
      next.catch(() => {}),
    );
    return next;
  }

  /**
   * Works out the room's sandbox again: whether its VM runs and, when it does, its work as the VM sees it; else its
   * work as last reported, or on its branch. Called when that may have changed, never on a timer; one room's refreshes
   * run in turn. Never starts a VM.
   */
  refresh(room: Room): Promise<void> {
    const next = (this.refreshing.get(room.id) ?? Promise.resolve())
      .then(async () => {
        if (!this.running.has(room.id)) {
          const vm = await Vm.get(this.name(room)).catch(() => undefined);
          if (vm && (await vm.status()) === "running") this.track(room, vm);
        }
        const vm = this.running.get(room.id);
        if (vm && this.hasClone(room)) await this.report(room, vm);
        if (this.hasClone(room)) {
          const observed = await this.observation(room);
          this.show(room, {
            ...(observed && { diff: observed.diff }),
            ...(observed && observed.at < this.started && { observedAt: observed.at }),
          });
        } else this.show(room, { diff: await branchDiff(this.cwd, room.branch, room.base) });
      })
      .catch((error) => console.error(`#${room.id}'s sandbox: ${error instanceof Error ? error.message : error}`));
    this.refreshing.set(room.id, next);
    return next;
  }

  /**
   * Saves the room's work on its branch in the repo, committed when it wasn't, then gives back its VM and clone. When
   * git won't take the work, the clone stays and the error says why.
   */
  async close(room: Room): Promise<string> {
    const vm = this.hasClone(room) ? await this.vm(room) : undefined;
    return this.exclusive(room, async () => {
      const { branch } = room;
      if (!vm || !this.hasClone(room)) {
        await this.remove(room);
        return (await commitOf(this.cwd, `refs/heads/${branch}`)) ? `Its work is on ${branch}.` : "It had no sandbox.";
      }
      await this.save(room, vm);
      const ref = `refs/heads/${branch}`;
      await this.fetch(room, vm, ref);
      const subject = (await git(this.cwd, "log", "-1", "--format=%h %s", ref)).trim();
      await this.remove(room);
      return `Its work is on ${branch} (${subject}), and its sandbox is removed.`;
    });
  }

  /**
   * Merges the repo's `branch` into the room's clone, its pending work committed first. Conflicts stay in the clone
   * for the room to resolve. Returns what happened, and whether the room has something to act on.
   */
  async pull(room: Room, branch: string): Promise<{ text: string; act: boolean }> {
    const { cwd } = this;
    const ref = `refs/heads/${branch}`;
    const tip = await commitOf(cwd, ref);
    if (!tip) throw new BoardError(`The repo has no branch "${branch}".`);
    const vm = await this.vm(room);
    return this.exclusive(room, async () => {
      await this.save(room, vm);
      const run = (...args: string[]) => this.git(room, vm, args);
      const before = commitId(await run("rev-parse", "HEAD"));
      if (await isAncestor(cwd, tip, before)) return { text: `#${room.id} already has ${branch}.`, act: false };
      // The VM sees only the clone: the branch comes to it as a bundle on its standard input.
      await this.exec(room, vm, ["sh", "-c", FETCH_BUNDLE, "fetch", ref], await bundle(cwd, ref));
      const commits = Number((await run("rev-list", "--count", `${before}..FETCH_HEAD`)).trim());
      if (!commits) return { text: `#${room.id} already has ${branch}.`, act: false };
      const merged = await run("merge", "--no-edit", "-m", `Merge ${branch} into ${room.branch}`, "FETCH_HEAD").catch(
        () => undefined,
      );
      if (merged === undefined) {
        const conflicts = (await run("diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
        if (!conflicts.length) throw new BoardError(`Merging ${branch} into #${room.id} failed.`);
        await this.refresh(room);
        return {
          text: `Merging ${branch} (${count(commits, "commit")}) into #${room.id} left conflicts in:\n${conflicts.join("\n")}\nResolve them in the sandbox and commit the merge.`,
          act: true,
        };
      }
      const files = (await run("diff", "--stat=80,50,20", before, "HEAD")).trim();
      await this.refresh(room);
      return { text: `Merged ${branch} (${count(commits, "commit")}) into #${room.id}.\n${files}`.trim(), act: true };
    });
  }

  /**
   * Puts the room's work on the repo's `branch`, its pending work committed first: creates the branch or fast-forwards
   * it. Git refuses a branch with commits the room doesn't have, and the branch the developer has checked out.
   */
  async push(room: Room, branch: string): Promise<string> {
    const { cwd } = this;
    await git(cwd, "check-ref-format", "--branch", branch);
    const ref = `refs/heads/${branch}`;
    const vm = this.hasClone(room) ? await this.vm(room) : undefined;
    return this.exclusive(room, async () => {
      const before = await commitOf(cwd, ref);
      if (vm && this.hasClone(room)) {
        await this.save(room, vm);
        const head = commitId(await this.git(room, vm, ["rev-parse", "HEAD"]));
        if (before && (await isAncestor(cwd, head, before))) return `${branch} already has #${room.id}'s work.`;
        await this.fetch(room, vm, ref).catch((error: Error) => refused(room, branch, error));
      } else {
        const kept = await commitOf(cwd, `refs/heads/${room.branch}`);
        if (!kept) throw new BoardError(`#${room.id} has no work yet: no sandbox, and no ${room.branch} in the repo.`);
        if (before && (await isAncestor(cwd, kept, before))) return `${branch} already has #${room.id}'s work.`;
        await git(cwd, "fetch", "--quiet", ".", `${kept}:${ref}`).catch((error: Error) => refused(room, branch, error));
      }
      const range = `${before ?? room.base}..${ref}`;
      const commits = (await git(cwd, "log", "--oneline", range)).trim();
      const files = (await git(cwd, "diff", "--stat=80,50,20", range)).trim();
      return `${before ? "Fast-forwarded" : "Created"} ${branch} with #${room.id}'s work:\n${commits}\n\n${files}`.trim();
    });
  }

  /**
   * Gives back the sandbox of each room unused for 14 days, its work kept on its branch; one that can't stays.
   * `idle(room)` says, just before, whether the room still is: nothing at work in it, and no use since.
   */
  async sweep(rooms: readonly Room[], idle: (room: Room) => Promise<boolean>): Promise<void> {
    for (const room of rooms.filter((room) => this.hasClone(room) && Date.now() - room.activeAt > KEEP_MS)) {
      if (this.running.has(room.id) || !(await idle(room))) continue;
      await this.close(room).catch((error) =>
        console.error(`#${room.id}'s sandbox stays: ${error instanceof Error ? error.message : error}`),
      );
    }
  }

  /** Makes the clone and runs the setup, once per room; a failure leaves nothing, so the next use tries again. */
  private prepare(room: Room): Promise<void> {
    let ready = this.ready.get(room.id);
    if (!ready) {
      ready = this.exclusive(room, () => this.make(room)).catch(async (error) => {
        this.ready.delete(room.id);
        if (!this.hasClone(room)) await rm(this.path(room), { recursive: true, force: true });
        throw error;
      });
      this.ready.set(room.id, ready);
    }
    return ready;
  }

  private async make(room: Room): Promise<void> {
    if (this.hasClone(room)) return;
    const { cwd } = this;
    const sandbox = this.template();
    const path = this.path(room);
    const { branch } = room;
    await rm(path, { recursive: true, force: true });
    await rm(this.observed(room), { force: true });
    await mkdir(path, { recursive: true });
    // Work kept in the repo when the room's last sandbox went is where the new one starts. A branch without the room's
    // base isn't its work.
    const kept = await commitOf(cwd, `refs/heads/${branch}`);
    if (kept && !(await isAncestor(cwd, room.base, kept)))
      throw new BoardError(
        `${branch} in the repo isn't from #${room.id}: it doesn't contain the commit the room opened on. Rename or delete that branch.`,
      );
    // The clone is new and the VM hasn't seen it yet: the host makes it.
    await git(cwd, "clone", "--quiet", "--no-checkout", cwd, path);
    await git(path, "checkout", "--quiet", "-b", branch, kept ?? room.base);
    // Sessions commit in it from their VM, so it takes the developer's name and email.
    for (const key of ["user.name", "user.email"]) {
      const value = (await gitMaybe(cwd, "config", "--get", key))?.trim();
      if (value) await git(path, "config", key, value);
    }
    const vm = await this.boot(room);
    if (sandbox.setup) {
      const setup = await vm.execWith("sh", (exec) => exec.args(["-c", sandbox.setup ?? ""]).cwd(path));
      if (setup.code !== 0)
        throw new BoardError(
          `The sandbox setup failed (exit ${setup.code}):\n${(setup.stdout() + setup.stderr()).trim()}`,
        );
    }
    // Agents commit in the VM.
    if ((await vm.execWith("sh", (exec) => exec.args(["-c", "command -v git"]))).code !== 0)
      throw new BoardError(
        `The sandbox image ${sandbox.image} has no git. Use an image with git, or install it in sandbox.setup.`,
      );
    await writeFile(this.marker(room), "");
    await this.refresh(room);
  }

  private async boot(room: Room): Promise<Vm> {
    const sandbox = this.template();
    const path = this.path(room);
    const vm = await Vm.builder(this.name(room))
      .image(sandbox.image)
      .cpus(sandbox.cpus)
      .memory(sandbox.memory)
      .rootDisk(sandbox.disk)
      // `mirror`: modes set in the VM reach the host, so git sees new files and exec bits as they are.
      .volume(path, (mount) => mount.bind(path).hostPermissions("mirror"))
      .workdir(path)
      .idleTimeoutSeconds(IDLE_SECONDS)
      .connectOrCreate();
    this.track(room, vm);
    return vm;
  }

  /** Commits what the room left uncommitted; refuses a merge the room hasn't finished. */
  private async save(room: Room, vm: Vm): Promise<void> {
    const run = (...args: string[]) => this.git(room, vm, args);
    const merging = await run("rev-parse", "--quiet", "--verify", "MERGE_HEAD").then(
      () => true,
      () => false,
    );
    if (merging || (await run("ls-files", "--unmerged")).trim())
      throw new BoardError(`#${room.id} has an unfinished merge. Its manager resolves and commits it first.`);
    if (!(await run("status", "--porcelain")).trim()) return;
    await run("add", "--all");
    await run("commit", "--quiet", "--no-verify", "--message", `Work left in #${room.id}`);
  }

  /**
   * Fetches the clone's `HEAD` into the repo's `ref`: as a bundle its VM makes, unless the repo has that commit. Git
   * refuses a ref with commits the room doesn't have, and the branch the developer has checked out.
   */
  private async fetch(room: Room, vm: Vm, ref: string): Promise<void> {
    const { cwd } = this;
    const head = commitId(await this.git(room, vm, ["rev-parse", "HEAD"]));
    if (await commitOf(cwd, head)) {
      await git(cwd, "fetch", "--quiet", ".", `${head}:${ref}`);
      return;
    }
    const dir = await mkdtemp(join(tmpdir(), "board-"));
    try {
      const file = join(dir, "work.bundle");
      const made = await this.exec(room, vm, ["git", "bundle", "create", "-", "HEAD", `^${room.base}`]);
      await writeFile(file, made.stdoutBytes());
      await git(cwd, "fetch", "--quiet", file, `HEAD:${ref}`);
      if ((await commitOf(cwd, ref)) !== head) throw new BoardError(`#${room.id}'s work didn't reach ${ref}.`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Git in the room's VM, in its clone. */
  private async git(room: Room, vm: Vm, args: string[]): Promise<string> {
    return (await this.exec(room, vm, ["git", ...args])).stdout();
  }

  /** A command in the room's VM, in its clone, with `stdin` when given; a failure throws what it said. */
  private async exec(room: Room, vm: Vm, [command = "", ...args]: string[], stdin?: Uint8Array): Promise<ExecOutput> {
    const result = await vm.execWith(command, (exec) => {
      exec.args(args).cwd(this.path(room));
      return stdin ? exec.stdinBytes(Buffer.from(stdin)) : exec;
    });
    if (result.code !== 0) throw new BoardError((result.stderr() + result.stdout()).trim() || `${command} failed.`);
    return result;
  }

  /** Has the room's running VM report its work, and keeps the report beside the clone. */
  private async report(room: Room, vm: Vm): Promise<void> {
    const separator = `\u0001${crypto.randomUUID()}\u0001`;
    const output = await this.exec(room, vm, ["sh", "-c", OBSERVE, "observe", room.base, separator]);
    const observed = observation(output.stdout(), separator);
    await Bun.write(this.observed(room), JSON.stringify(observed));
    this.observations.set(room.id, observed);
    for (const observer of this.observers.get(room.id) ?? []) observer();
  }

  /** What the room's VM last reported, by this process or one before it. */
  private async observation(room: Room): Promise<Observation | undefined> {
    const known = this.observations.get(room.id);
    if (known) return known;
    const file = Bun.file(this.observed(room));
    if (!(await file.exists())) return undefined;
    const kept: Observation = await file.json();
    this.observations.set(room.id, kept);
    return kept;
  }

  /** `read()` now, then after each report of the room's work, each value once. */
  private async *follow<T>(room: Room, signal: AbortSignal, read: () => Promise<T>): AsyncGenerator<T> {
    const reported = (changed: () => void) => {
      const observers = this.observers.get(room.id) ?? new Set();
      this.observers.set(room.id, observers.add(changed));
      return () => observers.delete(changed);
    };
    let last: string | undefined;
    for await (const value of observe([reported, (changed) => this.onChange(changed)], read, signal)) {
      const json = JSON.stringify(value);
      if (json === last) continue;
      last = json;
      yield value;
    }
  }

  private async stopVm(room: Room): Promise<Vm | undefined> {
    const vm = await Vm.get(this.name(room)).catch((error) => {
      if (error instanceof SandboxNotFoundError) return undefined;
      throw error;
    });
    if (vm && (await vm.status()) === "running") await vm.stop();
    return vm;
  }

  private async remove(room: Room): Promise<void> {
    if (await this.stopVm(room)) await Vm.remove(this.name(room));
    await rm(this.marker(room), { force: true });
    await rm(this.path(room), { recursive: true, force: true });
    await rm(this.observed(room), { force: true });
    this.observations.delete(room.id);
    this.ready.delete(room.id);
    await this.refresh(room);
  }

  private show(room: Room, work: Omit<SandboxState, "sandbox">): void {
    const sandbox = this.running.has(room.id) ? "running" : this.hasClone(room) ? "idle" : "none";
    const next = { sandbox, ...work } as const;
    if (JSON.stringify(next) === JSON.stringify(this.states.get(room.id))) return;
    this.states.set(room.id, next);
    for (const listener of this.listeners) listener();
  }

  /** Marks the room's VM running until it stops, by idleness or anything else. */
  private track(room: Room, vm: Vm): void {
    if (this.running.has(room.id)) return;
    this.running.set(room.id, vm);
    const { sandbox: _, ...work } = this.state(room.id);
    this.show(room, work);
    void vm.waitUntilStopped().finally(() => {
      this.running.delete(room.id);
      const { sandbox: _, ...work } = this.state(room.id);
      this.show(room, work);
    });
  }

  /** The room's clone: on the host, and at the same path in its VM. */
  private path = (room: Room) => join(this.dir, `room-${room.id}`);
  private marker = (room: Room) => join(this.dir, `room-${room.id}.ready`);
  /** What its VM last reported of the clone: beside it, where the VM can't write. */
  private observed = (room: Room) => join(this.dir, `room-${room.id}.json`);
  private name = (room: Room) => `${this.prefix}-room-${room.id}`;
}

/** Run in the VM with a bundle on its standard input: fetches the bundle's `$1` into the clone. */
const FETCH_BUNDLE = `set -e
bundle=$(mktemp)
trap 'rm -f "$bundle"' EXIT
cat > "$bundle"
git fetch --quiet "$bundle" "$1"`;

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Git's refusal to move `branch`, said for the coding agent. */
function refused(room: Room, branch: string, error: Error): never {
  if (error.message.includes("non-fast-forward"))
    throw new BoardError(
      `${branch} has commits #${room.id} doesn't, so it stays as it is. sandbox_pull ${branch} into the room first, or push to a new branch.`,
    );
  if (error.message.includes("checked out"))
    throw new BoardError(
      `${branch} is checked out in your repo, and Board never changes your checkout. Push to another branch and merge it there yourself.`,
    );
  throw new BoardError(`Git refused to update ${branch}: ${error.message}`);
}
