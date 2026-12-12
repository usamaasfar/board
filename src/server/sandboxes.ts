import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SandboxNotFoundError, Sandbox as Vm } from "microsandbox";
import type { Config } from "../config.ts";
import type { Room, Sandbox } from "../types.ts";
import { BoardError } from "./errors.ts";
import { clone, git } from "./git.ts";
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
  /** Rooms whose VM runs, as this server started them. */
  readonly running = new Live<number[]>([]);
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

  /** The room's sandbox, as the TUI shows it. */
  of(room: Room): Sandbox {
    return {
      id: `room-${room.id}`,
      room: room.id,
      branch: this.branch(room),
      path: this.path(room),
      createdAt: room.createdAt,
    };
  }

  /** The rooms whose sandbox exists now. */
  made(rooms: Room[]): Room[] {
    return rooms.filter((room) => existsSync(this.marker(room)));
  }

  /** Brings the room's work to its branch in the repo, committed when it wasn't, and gives back its clone and VM. */
  async close(room: Room): Promise<boolean> {
    const made = existsSync(this.marker(room));
    if (made) {
      await this.save(room, (...args) => git(this.path(room), ...args));
      await this.fetch(room, this.branch(room));
    }
    await this.remove(room);
    return made;
  }

  /**
   * Gives back the sandboxes of rooms unused for 14 days. Their work goes to their branch in the repo first, committed
   * when it wasn't; a sandbox whose work the repo can't take (its branch checked out there, or moved on) stays.
   */
  async sweep(rooms: Room[]): Promise<void> {
    for (const room of this.made(rooms).filter((room) => Date.now() - room.activeAt > KEEP_MS)) {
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
    // Work kept in the repo when the room's last sandbox went is where the new one starts.
    const kept = await git(cwd, "rev-parse", "--verify", "--quiet", branch).then(
      () => true,
      () => false,
    );
    await clone(cwd, path, branch, kept ? `origin/${branch}` : room.base);
    if (sandbox.setup) {
      const vm = await this.boot(room);
      const setup = await vm.execWith("sh", (exec) => exec.args(["-c", sandbox.setup ?? ""]).cwd(path));
      if (setup.code !== 0)
        throw new BoardError(
          `The sandbox setup failed (exit ${setup.code}):\n${(setup.stdout() + setup.stderr()).trim()}`,
        );
    }
    await writeFile(this.marker(room), "");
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
    this.follow(room.id, vm);
    return vm;
  }

  async pull(room: Room, branch: string): Promise<string> {
    await this.branchRef(branch);
    if (!existsSync(this.marker(room))) throw new BoardError(`#${room.id} has no sandbox.`);
    await this.save(room, await this.vmGit(room));
    const range = await this.fetch(room, branch);
    const cwd = this.config.cwd;
    const commits = (await git(cwd, "log", "--oneline", range)).trim();
    if (!commits) return `${branch} already has #${room.id}'s work.`;
    const files = (await git(cwd, "diff", "--name-status", range)).trim();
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
        await run("merge", "--no-edit", "FETCH_HEAD");
      } catch (error) {
        const conflicts = (await run("diff", "--name-only", "--diff-filter=U", "-z")).split("\0").filter(Boolean);
        if (!conflicts.length) throw error;
        return { commits, conflicts };
      }
      const destination = (await run("branch", "--show-current")).trim() || "detached HEAD";
      const head = (await run("log", "-1", "--format=%H %s")).trim();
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
  private async fetch(room: Room, branch: string): Promise<string> {
    const cwd = this.config.cwd;
    const ref = `refs/heads/${branch}`;
    const before = (await git(cwd, "rev-parse", "--verify", "--quiet", ref).catch(() => "")).trim();
    const head = (await git(this.path(room), "rev-parse", "HEAD")).trim();
    if (before !== head) await git(cwd, "fetch", this.path(room), `HEAD:${ref}`);
    return `${before || room.base}..${ref}`;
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

  private path = (room: Room) => join(this.dir, `room-${room.id}`);
  private marker = (room: Room) => join(this.dir, `room-${room.id}.ready`);
  private branch = (room: Room) => `board/room-${room.id}`;
  private name = (room: Room) => `${this.prefix}-room-${room.id}`;

  /** Marks the room's VM running until it stops, by idleness or anything else. */
  private follow(id: number, vm: Vm): void {
    if (this.running.value.includes(id)) return;
    this.running.set([...this.running.value, id]);
    void vm.waitUntilStopped().finally(() => this.running.set(this.running.value.filter((known) => known !== id)));
  }
}
