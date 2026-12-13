import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SandboxNotFoundError, Sandbox as Vm } from "microsandbox";
import type { Config } from "../../config.ts";
import type { Diff, FileChange } from "../../types.ts";
import { BoardError, type Room } from "../state.ts";
import { SandboxEnv } from "./env.ts";
import { commitOf, git, gitMaybe, isAncestor } from "./git.ts";

/** A VM with no command for this long stops; the next command starts it again. */
const IDLE_SECONDS = 5 * 60;
/** A room unused for this long gives its clone and VM back; its work stays on its branch in the repo. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** Untracked files larger than this count as changed without their lines. */
const MAX_COUNTED_BYTES = 1024 * 1024;

/** What the overview shows of a room's sandbox. */
export type SandboxState = { sandbox: "running" | "idle" | "none"; diff?: Diff };

/**
 * Each room's sandbox: a clone of the repo on `board/room-<id>`, and a microVM with the clone mounted at the same path.
 * Made on first use, with the setup run once; stopped when idle; given back when the room closes or goes unused for 14
 * days, its work kept on its branch in the repo. Reading one never makes a clone, starts a VM or changes Git state.
 */
export class Sandboxes {
  private readonly states = new Map<number, SandboxState>();
  private readonly listeners = new Set<() => void>();
  private readonly running = new Set<number>();
  private readonly ready = new Map<number, Promise<void>>();
  /** Operations that change a room's clone, one at a time per room. */
  private readonly locks = new Map<number, Promise<unknown>>();
  private readonly refreshing = new Map<number, Promise<void>>();
  private readonly prefix: string;

  constructor(
    /** Where the clones live, a real path: the VM mounts it as is. */
    private readonly dir: string,
    public config: Config,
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

  /** Whether the room has a clone, ready for work. */
  hasClone(room: Room): boolean {
    return existsSync(this.marker(room));
  }

  /** The room's VM, running, with its clone ready. */
  async vm(room: Room): Promise<Vm> {
    await this.prepare(room);
    return this.boot(room);
  }

  /** Runs `work` alone among the operations that change the room's clone. */
  exclusive<T>(room: Room, work: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(room.id) ?? Promise.resolve()).then(work);
    this.locks.set(
      room.id,
      next.catch(() => {}),
    );
    return next;
  }

  /**
   * Works out the room's sandbox again: whether its VM runs, and its work against the commit it opened on. Called when
   * that may have changed, never on a timer; one room's refreshes run in turn. Reads only.
   */
  refresh(room: Room): Promise<void> {
    const next = (this.refreshing.get(room.id) ?? Promise.resolve())
      .then(async () => {
        if (!this.running.has(room.id)) {
          const vm = await Vm.get(this.name(room)).catch(() => undefined);
          if (vm && (await vm.status()) === "running") this.follow(room, vm);
        }
        this.show(room, await this.diff(room));
      })
      .catch((error) => console.error(`#${room.id}'s sandbox: ${error instanceof Error ? error.message : error}`));
    this.refreshing.set(room.id, next);
    return next;
  }

  /**
   * Saves the room's work on `board/room-<n>` in the repo, committed when it wasn't, then gives back its VM and clone.
   * When git won't take the work, the clone stays and the error says why.
   */
  async close(room: Room): Promise<string> {
    return this.exclusive(room, async () => {
      if (!this.hasClone(room)) {
        await this.remove(room);
        return (await commitOf(this.config.cwd, `refs/heads/${this.branch(room)}`))
          ? `Its work is on ${this.branch(room)}.`
          : "It had no sandbox.";
      }
      // Its VM stops first: nothing works in the clone while it's saved, and no VM sees Git change under it.
      await this.stopVm(room);
      await this.save(room, (...args) => git(this.path(room), ...args));
      const head = (await git(this.path(room), "rev-parse", "HEAD")).trim();
      const ref = `refs/heads/${this.branch(room)}`;
      if ((await commitOf(this.config.cwd, ref)) !== head)
        await git(this.config.cwd, "fetch", this.path(room), `HEAD:${ref}`);
      const subject = (await git(this.config.cwd, "log", "-1", "--format=%h %s", ref)).trim();
      await this.remove(room);
      return `Its work is on ${this.branch(room)} (${subject}), and its sandbox is removed.`;
    });
  }

  /**
   * Merges the repo's `branch` into the room's clone, its pending work committed first. Conflicts stay in the clone
   * for the room to resolve. Returns what happened, and whether the room has something to act on.
   */
  async pull(room: Room, branch: string): Promise<{ text: string; act: boolean }> {
    const cwd = this.config.cwd;
    const ref = `refs/heads/${branch}`;
    if (!(await commitOf(cwd, ref))) throw new BoardError(`The repo has no branch "${branch}".`);
    const run = await this.vmGit(room);
    return this.exclusive(room, async () => {
      await this.save(room, run);
      // The VM sees only the clone: the branch comes to it as a bundle there.
      const dir = await mkdtemp(join(this.path(room), ".git", "board-pull-"));
      try {
        const bundle = join(dir, "branch.bundle");
        await git(cwd, "bundle", "create", "--quiet", bundle, ref);
        await run("fetch", "--quiet", bundle, ref);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      const before = (await run("rev-parse", "HEAD")).trim();
      const commits = Number((await run("rev-list", "--count", `${before}..FETCH_HEAD`)).trim());
      if (!commits) return { text: `#${room.id} already has ${branch}.`, act: false };
      const merged = await run(
        "merge",
        "--no-edit",
        "-m",
        `Merge ${branch} into ${this.branch(room)}`,
        "FETCH_HEAD",
      ).catch(() => undefined);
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
    const cwd = this.config.cwd;
    await git(cwd, "check-ref-format", "--branch", branch);
    const ref = `refs/heads/${branch}`;
    const run = this.hasClone(room) ? await this.vmGit(room) : undefined;
    return this.exclusive(room, async () => {
      const clone = this.hasClone(room);
      if (run) await this.save(room, run);
      const source = clone ? this.path(room) : cwd;
      const sourceRef = clone ? "HEAD" : `refs/heads/${this.branch(room)}`;
      const head = await commitOf(source, sourceRef);
      if (!head)
        throw new BoardError(`#${room.id} has no work yet: no sandbox, and no ${this.branch(room)} in the repo.`);
      const before = await commitOf(cwd, ref);
      if (before && (await isAncestor(cwd, head, before).catch(() => false)))
        return `${branch} already has #${room.id}'s work.`;
      await git(cwd, "fetch", "--quiet", source, `${sourceRef}:${ref}`).catch((error: Error) => {
        if (error.message.includes("non-fast-forward"))
          throw new BoardError(
            `${branch} has commits #${room.id} doesn't, so it stays as it is. sandbox_pull ${branch} into the room first, or push to a new branch.`,
          );
        if (error.message.includes("checked out"))
          throw new BoardError(
            `${branch} is checked out in your repo, and Board never changes your checkout. Push to another branch and merge it there yourself.`,
          );
        throw new BoardError(`Git refused to update ${branch}: ${error.message}`);
      });
      const range = `${before ?? room.base}..${ref}`;
      const commits = (await git(cwd, "log", "--oneline", range)).trim();
      const files = (await git(cwd, "diff", "--stat=80,50,20", range)).trim();
      return `${before ? "Fast-forwarded" : "Created"} ${branch} with #${room.id}'s work:\n${commits}\n\n${files}`.trim();
    });
  }

  /** Gives back the sandboxes of rooms unused for 14 days, their work kept on their branches; one that can't stays. */
  async sweep(rooms: readonly Room[]): Promise<void> {
    for (const room of rooms.filter((room) => this.hasClone(room) && Date.now() - room.activeAt > KEEP_MS)) {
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
    const { cwd, sandbox } = this.config;
    const path = this.path(room);
    const branch = this.branch(room);
    await rm(path, { recursive: true, force: true });
    await mkdir(path, { recursive: true });
    // Work kept in the repo when the room's last sandbox went is where the new one starts. A branch without the room's
    // base is another room's, from a Board whose data went.
    const kept = await commitOf(cwd, `refs/heads/${branch}`);
    if (kept && !(await isAncestor(cwd, room.base, kept)))
      throw new BoardError(
        `${branch} in the repo isn't from #${room.id}: it doesn't contain the commit the room opened on. Rename or delete that branch.`,
      );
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
    const { sandbox } = this.config;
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
    this.follow(room, vm);
    return vm;
  }

  /** Commits what the room left uncommitted; refuses a merge the room hasn't finished. */
  private async save(room: Room, run: Git): Promise<void> {
    if (existsSync(join(this.path(room), ".git", "MERGE_HEAD")) || (await run("ls-files", "--unmerged")).trim())
      throw new BoardError(`#${room.id} has an unfinished merge. Its manager resolves and commits it first.`);
    if (!(await run("status", "--porcelain")).trim()) return;
    await run("add", "--all");
    await run("commit", "--quiet", "--no-verify", "--message", `Work left in #${room.id}`);
  }

  /**
   * Git in the room's VM, in its clone. Git that changes a clone while its VM may run runs there: the VM doesn't see
   * files the host replaces under it (Git rewrites its index and refs by renaming), and would work from stale ones.
   */
  private async vmGit(room: Room): Promise<Git> {
    const vm = await this.vm(room);
    return async (...args) => {
      const result = await vm.execWith("git", (exec) => exec.args(args).cwd(this.path(room)));
      if (result.code !== 0)
        throw new BoardError((result.stderr() + result.stdout()).trim() || `git ${args[0]} failed.`);
      return result.stdout();
    };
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
    this.ready.delete(room.id);
    await this.refresh(room);
  }

  private show(room: Room, diff: Diff | undefined): void {
    const sandbox = this.running.has(room.id) ? "running" : this.hasClone(room) ? "idle" : "none";
    const next = { sandbox, diff } as const;
    if (JSON.stringify(next) === JSON.stringify(this.states.get(room.id))) return;
    this.states.set(room.id, next);
    for (const listener of this.listeners) listener();
  }

  /** One file's changes in the room's work, as `git diff` shows them; empty when it has none. */
  async patch(room: Room, path: string): Promise<string> {
    if (this.hasClone(room)) {
      const tracked = await git(this.path(room), "diff-index", "-p", "--no-renames", room.base, "--", path);
      if (tracked) return tracked;
      // An untracked file: its whole text is new.
      return (await gitMaybe(this.path(room), "diff", "--no-index", "--", "/dev/null", path)) ?? "";
    }
    const branch = await commitOf(this.config.cwd, `refs/heads/${this.branch(room)}`);
    return branch ? git(this.config.cwd, "diff", "--no-renames", room.base, branch, "--", path) : "";
  }

  /**
   * The room's work against the commit it opened on: in its clone, with what isn't committed yet and new files; else
   * on its branch in the repo. Nothing when it has no work anywhere.
   */
  private async diff(room: Room): Promise<Diff | undefined> {
    const clone = this.hasClone(room);
    const cwd = clone ? this.path(room) : this.config.cwd;
    const branch = clone ? undefined : await commitOf(cwd, `refs/heads/${this.branch(room)}`);
    if (!clone && !branch) return undefined;
    const range = clone ? [room.base] : [room.base, branch ?? ""];
    // In a clone, `diff-index`: `git diff` would refresh the clone's index, replacing it under the VM.
    const run = (format: string) => git(cwd, clone ? "diff-index" : "diff", "--no-renames", "-z", format, ...range);
    const [numstat, status] = await Promise.all([run("--numstat"), run("--name-status")]);
    // `--name-status -z`: status and path, each ended by NUL.
    const statuses = new Map<string, string>();
    const fields = status.split("\0");
    for (let i = 0; i + 1 < fields.length; i += 2) statuses.set(fields[i + 1] ?? "", fields[i] ?? "");
    // `--numstat -z`: added, removed and path, tab-separated, ended by NUL; `-` for binary files.
    const files: FileChange[] = numstat
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [added = "", removed = "", path = ""] = line.split("\t");
        return { path, status: statuses.get(path) ?? "M", added: Number(added) || 0, removed: Number(removed) || 0 };
      });
    if (clone) {
      const untracked = (await git(cwd, "ls-files", "-z", "--others", "--exclude-standard"))
        .split("\0")
        .filter(Boolean);
      for (const path of untracked) files.push({ path, status: "A", added: await lines(join(cwd, path)), removed: 0 });
    }
    const sum = (key: "added" | "removed") => files.reduce((total, file) => total + file[key], 0);
    return { files, added: sum("added"), removed: sum("removed") };
  }

  /** Marks the room's VM running until it stops, by idleness or anything else. */
  private follow(room: Room, vm: Vm): void {
    if (this.running.has(room.id)) return;
    this.running.add(room.id);
    this.show(room, this.state(room.id).diff);
    void vm.waitUntilStopped().finally(() => {
      this.running.delete(room.id);
      this.show(room, this.state(room.id).diff);
    });
  }

  /** The room's clone: on the host, and at the same path in its VM. */
  readonly path = (room: Room) => join(this.dir, `room-${room.id}`);
  readonly branch = (room: Room) => `board/room-${room.id}`;
  private marker = (room: Room) => join(this.dir, `room-${room.id}.ready`);
  private name = (room: Room) => `${this.prefix}-room-${room.id}`;
}

type Git = (...args: string[]) => Promise<string>;

/** Lines in a text file; 0 for a binary or large one. */
async function lines(path: string): Promise<number> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_COUNTED_BYTES) return 0;
  const bytes = await readFile(path);
  if (bytes.includes(0)) return 0;
  const text = bytes.toString("utf8");
  return text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
