import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SandboxNotFoundError, Sandbox as Vm } from "microsandbox";
import type { Config } from "../config.ts";
import type { Diff, Room, Sandbox } from "../types.ts";
import { BoardError } from "./errors.ts";
import { clone, git, isAncestor, isBranch } from "./git.ts";
import { Live } from "./live.ts";
import { SandboxEnv } from "./sandbox-env.ts";

/** A VM with no command for this long stops; the next command starts it again. */
const IDLE_SECONDS = 5 * 60;
/** A room unused for this long gives its clone and VM back; its work stays on its branch in the repo. */
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Each room's sandbox: a clone of the repo on `board/room-<id>`, and a microVM with the clone mounted at the same path.
 * Made on first use, with the setup run once; stopped when idle; given back when the room goes unused for 14 days.
 */
export class Sandboxes {
  /** Each room's sandbox as the TUI shows it; rooms that never had one aren't in it. */
  readonly shown = new Live<Record<number, Sandbox>>({});
  private readonly running = new Set<number>();
  private readonly refreshing = new Map<number, Promise<void>>();
  private readonly ready = new Map<number, Promise<void>>();
  private readonly prefix: string;

  constructor(
    /** Where the clones live, a real path: the VM mounts it as is. */
    private readonly dir: string,
    private readonly config: Config,
  ) {
    // VM names are global to the machine: tell workspaces apart by where their data lives.
    this.prefix = `board-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`;
  }

  /** The room's sandbox as Pi Durable's execution environment. */
  env(room: Room): SandboxEnv {
    return new SandboxEnv(`room-${room.id}`, this.path(room), () => this.vm(room));
  }

  /** The room's VM, running, with its clone ready. */
  async vm(room: Room): Promise<Vm> {
    await this.prepare(room);
    return this.boot(room);
  }

  /**
   * Works out the room's sandbox again: its status, and its work against the branch it opened from. Called when that
   * work may have changed, never on a timer; one room's refreshes run in turn.
   */
  refresh(room: Room): Promise<void> {
    const next = (this.refreshing.get(room.id) ?? Promise.resolve())
      .then(async () => this.show(room, await this.diff(room)))
      .catch((error) => console.error(`#${room.id}'s sandbox: ${error instanceof Error ? error.message : error}`));
    this.refreshing.set(room.id, next);
    return next;
  }

  /** Brings the room's work to its branch in the repo, committed when it wasn't, and gives back its clone and VM. */
  async close(room: Room): Promise<boolean> {
    const made = existsSync(this.marker(room));
    if (made) {
      await this.save(room, (...args) => git(this.path(room), ...args));
      await this.fetch(room, this.branch(room));
    }
    await this.remove(room);
    await this.refresh(room);
    return made;
  }

  /**
   * Gives back the sandboxes of rooms unused for 14 days. Their work goes to their branch in the repo first, committed
   * when it wasn't; a sandbox whose work the repo can't take (its branch checked out there, or moved on) stays.
   */
  async sweep(rooms: Room[]): Promise<void> {
    const unused = rooms.filter((room) => existsSync(this.marker(room)) && Date.now() - room.activeAt > KEEP_MS);
    for (const room of unused) {
      try {
        await this.close(room);
      } catch (error) {
        console.error(`#${room.id}'s sandbox stays: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /** Makes the clone and runs the setup, once per room; a failure leaves nothing, so the next use tries again. */
  private prepare(room: Room): Promise<void> {
    let ready = this.ready.get(room.id);
    if (!ready) {
      ready = this.make(room).catch(async (error) => {
        this.ready.delete(room.id);
        await this.remove(room);
        throw error;
      });
      this.ready.set(room.id, ready);
    }
    return ready;
  }

  private async make(room: Room): Promise<void> {
    if (existsSync(this.marker(room))) return;
    const { cwd, sandbox } = this.config;
    const path = this.path(room);
    const branch = this.branch(room);
    await rm(path, { recursive: true, force: true });
    await mkdir(path, { recursive: true });
    // Work kept in the repo when the room's last sandbox went is where the new one starts. A branch without the
    // room's base is another room's, from a workspace whose data went.
    const kept = await isBranch(cwd, branch);
    if (kept && !(await isAncestor(cwd, room.base, branch)))
      throw new BoardError(
        `${branch} in the repo isn't from #${room.id}: it doesn't contain the commit the room opened on. Rename or delete that branch.`,
      );
    await clone(cwd, path, branch, kept ? `origin/${branch}` : room.base);
    const vm = await this.boot(room);
    if (sandbox.setup) {
      const setup = await vm.execWith("sh", (exec) => exec.args(["-c", sandbox.setup ?? ""]).cwd(path));
      if (setup.code !== 0)
        throw new BoardError(
          `The sandbox setup failed (exit ${setup.code}):\n${(setup.stdout() + setup.stderr()).trim()}`,
        );
    }
    // Agents commit in the VM, and sandbox_pull and sandbox_push run git there.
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

  async pull(room: Room, branch: string): Promise<string> {
    const ref = await this.branchRef(branch);
    if (!existsSync(this.marker(room))) throw new BoardError(`#${room.id} has no sandbox.`);
    await this.save(room, await this.vmGit(room));
    // The room's work always reaches its own branch in the repo; the named branch follows when it can fast-forward.
    await this.fetch(room, this.branch(room));
    const cwd = this.config.cwd;
    const roomRef = `refs/heads/${this.branch(room)}`;
    const head = (await git(cwd, "rev-parse", roomRef)).trim();
    const before = (await git(cwd, "rev-parse", "--verify", "--quiet", ref).catch(() => "")).trim();
    if (before && (await isAncestor(cwd, head, before))) return `${branch} already has #${room.id}'s work.`;
    if (before && !(await isAncestor(cwd, before, head)))
      return `${branch} has commits #${room.id} doesn't, so it stays as it is. #${room.id}'s work is on ${this.branch(room)}: merge it into ${branch} and resolve any conflicts on your side, or sandbox_push ${branch} for the room to merge.`;
    await git(cwd, "fetch", ".", `${roomRef}:${ref}`);
    const range = `${before || room.base}..${ref}`;
    const commits = (await git(cwd, "log", "--oneline", range)).trim();
    const files = (await git(cwd, "diff", "--name-status", range)).trim();
    await this.refresh(room);
    return `${branch}, new:\n${commits}${files ? `\n\nFiles:\n${files}` : ""}`;
  }

  async push(room: Room, branch: string): Promise<{ commits: number; conflicts: string[]; summary?: string }> {
    const ref = await this.branchRef(branch);
    const cwd = this.config.cwd;
    await git(cwd, "show-ref", "--verify", ref);
    const run = await this.vmGit(room);
    const dir = await mkdtemp(join(this.path(room), ".git", "board-push-"));
    try {
      const bundle = join(dir, "branch.bundle");
      await git(cwd, "bundle", "create", bundle, ref);
      await this.save(room, run);
      await run("fetch", "--quiet", bundle, ref);
      const before = (await run("rev-parse", "HEAD")).trim();
      const commits = Number(await run("rev-list", "--count", `${before}..FETCH_HEAD`));
      if (!commits) return { commits, conflicts: [] };
      try {
        await run(
          "merge",
          "--no-edit",
          "--message",
          `Merge local branch ${branch} into ${this.branch(room)}`,
          "FETCH_HEAD",
        );
      } catch (error) {
        const conflicts = (await run("diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
        if (!conflicts.length) throw error;
        return { commits, conflicts };
      }
      const destination = (await run("branch", "--show-current")).trim() || "detached HEAD";
      const head = (await run("log", "-1", "--format=%H %s")).trim();
      await this.refresh(room);
      const files = (await run("diff", "--stat=80,50,20", before, "HEAD")).trim();
      return { commits, conflicts: [], summary: `Sandbox ${destination}: ${head}${files ? `\n\n${files}` : ""}` };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async branchRef(branch: string): Promise<string> {
    const ref = `refs/heads/${branch}`;
    await git(this.config.cwd, "check-ref-format", ref);
    return ref;
  }

  private async vmGit(room: Room): Promise<(...args: string[]) => Promise<string>> {
    const vm = await this.vm(room);
    return async (...args) => {
      const result = await vm.execWith("git", (exec) => exec.args(args).cwd(this.path(room)));
      if (result.code !== 0)
        throw new BoardError((result.stderr() + result.stdout()).trim() || `git ${args[0]} failed.`);
      return result.stdout();
    };
  }

  private async save(room: Room, run: (...args: string[]) => Promise<string>): Promise<void> {
    // Don't stage unresolved files or finish a merge the room hasn't resolved itself.
    if (existsSync(join(this.path(room), ".git", "MERGE_HEAD")) || (await run("ls-files", "--unmerged")).trim())
      throw new BoardError(`#${room.id} has an unfinished merge.`);
    if (!(await run("status", "--porcelain")).trim()) return;
    await run("add", "--all");
    await run("commit", "--quiet", "--message", `Work left in #${room.id}`);
  }

  /** Fetch from the clone without changing the developer's checkout. */
  private async fetch(room: Room, branch: string): Promise<void> {
    const cwd = this.config.cwd;
    const ref = `refs/heads/${branch}`;
    const before = (await git(cwd, "rev-parse", "--verify", "--quiet", ref).catch(() => "")).trim();
    const head = (await git(this.path(room), "rev-parse", "HEAD")).trim();
    if (before !== head) await git(cwd, "fetch", this.path(room), `HEAD:${ref}`);
  }

  private async remove(room: Room): Promise<void> {
    const vm = await Vm.get(this.name(room)).catch((error) => {
      if (error instanceof SandboxNotFoundError) return undefined;
      throw error;
    });
    if (vm) {
      if ((await vm.status()) === "running") await vm.stop();
      await Vm.remove(this.name(room));
    }
    await rm(this.marker(room), { force: true });
    await rm(this.path(room), { recursive: true, force: true });
    this.ready.delete(room.id);
  }

  private show(room: Room, diff: Diff | undefined): void {
    const status = this.running.has(room.id) ? "active" : existsSync(this.marker(room)) ? "idle" : "removed";
    const { [room.id]: _, ...rest } = this.shown.value;
    // A room that never had a sandbox has no work anywhere: nothing to show.
    this.shown.set(diff || status === "active" ? { ...rest, [room.id]: { room: room.id, status, diff } } : rest);
  }

  /** One file's changes in the room's work, as `git diff` shows them; empty when it has none. */
  async patch(room: Room, path: string): Promise<string> {
    const at = await this.compare(room);
    return at ? git(at.cwd, "diff", "--no-renames", ...at.range, "--", path) : "";
  }

  /** The room's work: each file it changed, with lines added and removed. */
  private async diff(room: Room): Promise<Diff | undefined> {
    const at = await this.compare(room);
    if (!at) return undefined;
    const run = (format: string) => git(at.cwd, "diff", "--no-renames", "-z", format, ...at.range);
    const [numstat, status] = await Promise.all([run("--numstat"), run("--name-status")]);
    // `--name-status -z`: status and path, each ended by NUL.
    const statuses = new Map<string, string>();
    const fields = status.split("\0");
    for (let i = 0; i + 1 < fields.length; i += 2) statuses.set(fields[i + 1] ?? "", fields[i] ?? "");
    // `--numstat -z`: added, removed and path, tab-separated, ended by NUL; `-` for binary files.
    const files = numstat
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
   * Where `git diff` compares the room's work against the branch it opened from (the commit it opened on, when that's
   * gone or there was none), from where they diverged, as a pull request does: in its clone, with what isn't committed
   * yet; else on its branch in the repo. Nothing when the room has no work anywhere.
   */
  private async compare(room: Room): Promise<{ cwd: string; range: string[] } | undefined> {
    const { cwd } = this.config;
    const clone = existsSync(this.marker(room));
    const branch = this.branch(room);
    if (!clone && !(await isBranch(cwd, branch))) return undefined;
    const from = room.from && (await isBranch(cwd, room.from)) ? room.from : undefined;
    if (!clone) return { cwd, range: ["--merge-base", from ?? room.base, branch] };
    // The clone's origin is the repo: fetching it is local and cheap.
    await git(this.path(room), "fetch", "--quiet", "origin");
    return { cwd: this.path(room), range: ["--merge-base", from ? `origin/${from}` : room.base] };
  }

  /** Marks the room's VM active until it stops, by idleness or anything else. */
  private follow(room: Room, vm: Vm): void {
    if (this.running.has(room.id)) return;
    this.running.add(room.id);
    this.show(room, this.shown.value[room.id]?.diff);
    void vm.waitUntilStopped().finally(() => {
      this.running.delete(room.id);
      this.show(room, this.shown.value[room.id]?.diff);
    });
  }

  /** The room's clone: on the host, and at the same path in its VM. */
  readonly path = (room: Room) => join(this.dir, `room-${room.id}`);
  private marker = (room: Room) => join(this.dir, `room-${room.id}.ready`);
  private branch = (room: Room) => `board/room-${room.id}`;
  private name = (room: Room) => `${this.prefix}-room-${room.id}`;
}
