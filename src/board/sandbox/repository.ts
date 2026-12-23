import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** A branch name that is safe to put in a Git command or a shell script. */
export function checkBranch(name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) throw new Error(`"${name}" isn't a branch name.`);
  return name;
}

/** Who commits are by. */
export type Identity = { name: string; email: string };

/** Who a room's commits are by when the developer's Git has no name or email. */
export const BOARD_IDENTITY: Identity = { name: "Board", email: "board@localhost" };

export type RoomBase = { branch: string; commit: string };

/** The start and comparison pins and the private bundle needed until the sandbox is seeded. */
export type RoomSeed = { id: string; comparison: RoomBase; worktree: boolean };

/** A snapshot transfers file bytes, not the output of Git's clean or checkout conversions. */
export const RAW_ATTRIBUTES = "* -text -crlf -filter -ident -working-tree-encoding";

const FETCH_MS = 15_000;

/** The developer's repository. Git runs on it here, on the host, with none of the Board's credentials. */
export class Repository {
  constructor(private readonly directory: string) {}

  /** Resolves the locally known default branch without contacting the remote. */
  async defaultBase(): Promise<RoomBase> {
    const origin = "refs/remotes/origin/";
    const target = await this.git("symbolic-ref", "--quiet", `${origin}HEAD`).catch(() => "");
    const branches = target.startsWith(origin) ? [target.slice(origin.length)] : ["main", "master"];
    for (const branch of branches) {
      const commit = await this.tip(`refs/heads/${branch}`);
      if (commit) return { branch, commit };
    }
    throw new Error(`No local default branch with a commit. Expected ${branches.join(" or ")}.`);
  }

  /** Writes one self-contained seed before admission; startup never depends on live refs or checkout files. */
  async seed(
    file: string,
    id: string,
    branch?: string,
    signal?: AbortSignal,
  ): Promise<{ base: RoomBase; seed: RoomSeed }> {
    signal?.throwIfAborted();
    const comparison = await this.defaultBase();
    const fetchRef = `refs/board/admission/${id}`;
    const scratch = await mkdtemp(`${file}-`);
    try {
      const base = branch === undefined ? comparison : await this.startingPoint(branch, fetchRef, signal);
      const [root, objects, format] = await Promise.all([
        this.git("rev-parse", "--show-toplevel"),
        this.git("rev-parse", "--path-format=absolute", "--git-path", "objects"),
        this.git("rev-parse", "--show-object-format"),
      ]);
      const env = { HOME: scratch, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
      const staging = new Repository(scratch);
      const run = async (...args: string[]) => (await staging.run(args, { env })).toString().trim();
      await run("init", "--bare", `--object-format=${format}`, "--template=");
      await mkdir(join(scratch, "objects", "info"), { recursive: true });
      await writeFile(join(scratch, "objects", "info", "alternates"), `${objects}\n`);
      const refs = ["refs/heads/start", "refs/heads/comparison"];
      await run("update-ref", "refs/heads/start", base.commit);
      await run("update-ref", "refs/heads/comparison", comparison.commit);
      const checkedOut = branch === undefined ? await this.git("symbolic-ref", "-q", "HEAD").catch(() => "") : "";
      const worktree = checkedOut === `refs/heads/${base.branch}`;
      if (worktree) {
        const work = new Repository(root);
        const source = (...args: string[]) => work.run(["-c", "core.fsmonitor=false", ...args]);
        // Use Git's real ignore rules, but do not reuse the index stat cache. Keep sparse paths index-only
        // so their absence is not captured as a deletion.
        const index = await source("ls-files", "--stage", "-z");
        const untracked = await source("ls-files", "--others", "--exclude-standard", "-z");
        const sparse = (await source("ls-files", "-t", "-z"))
          .toString("latin1")
          .split("\0")
          .flatMap((entry) => (entry.startsWith("S ") ? [`${entry.slice(2)}\0`] : []))
          .join("");
        const capture = (args: string[], input?: Buffer) =>
          work.run(args, {
            env: { ...env, GIT_DIR: scratch, GIT_WORK_TREE: root },
            input,
          });
        await mkdir(join(scratch, "info"), { recursive: true });
        await writeFile(join(scratch, "info", "attributes"), `${RAW_ATTRIBUTES}\n`);
        await capture(["update-index", "-z", "--index-info"], index);
        if (sparse) await capture(["update-index", "--skip-worktree", "-z", "--stdin"], Buffer.from(sparse, "latin1"));
        await capture(["add", "-u"]);
        // Unlike `git add` with these paths as pathspecs, update-index does not recurse into directories.
        if (untracked.length) await capture(["update-index", "--add", "-z", "--stdin"], untracked);
        const tree = (await capture(["write-tree"])).toString().trim();
        if (
          checkedOut !== (await this.git("symbolic-ref", "-q", "HEAD").catch(() => "")) ||
          base.commit !== (await this.tip(checkedOut))
        ) {
          throw new Error("The default checkout changed while opening the room. Retry room_create.");
        }
        const snapshot =
          tree === (await run("rev-parse", `${base.commit}^{tree}`))
            ? base.commit
            : await run(
                "-c",
                "user.name=Board",
                "-c",
                "user.email=board@localhost",
                "commit-tree",
                tree,
                "-p",
                base.commit,
                "-m",
                "Initial room working files",
              );
        const ref = "refs/heads/snapshot";
        await run("update-ref", ref, snapshot);
        refs.push(ref);
      }
      signal?.throwIfAborted();
      await run("bundle", "create", resolve(file), ...refs);
      await chmod(file, 0o600);
      return { base, seed: { id, comparison, worktree } };
    } finally {
      await rm(scratch, { recursive: true, force: true });
      if (branch !== undefined && (await this.tip(fetchRef)))
        await this.git("-c", "core.hooksPath=/dev/null", "update-ref", "-d", fetchRef);
    }
  }

  /** Resolves a local name or a configured remote/name; refuses collisions rather than guessing. */
  private async startingPoint(name: string, fetchRef: string, signal?: AbortSignal): Promise<RoomBase> {
    checkBranch(name);
    await this.git("check-ref-format", `refs/heads/${name}`);
    const local = await this.tip(`refs/heads/${name}`);
    const remotes = (await this.git("remote")).split("\n").filter((remote) => remote && name.startsWith(`${remote}/`));
    if (remotes.length > 1 || (local && remotes.length))
      throw new Error(`Ambiguous branch "${name}": matches a local branch or more than one configured remote.`);
    if (local) return { branch: name, commit: local };
    const remote = remotes[0];
    if (!remote) throw new Error(`No local branch "${name}" or matching configured remote.`);
    const branch = name.slice(remote.length + 1);
    await this.git("check-ref-format", `refs/heads/${branch}`);
    try {
      // A unique destination is never a stale tracking ref. Disable implicit ref updates and submodule fetches.
      await this.fetch(remote, branch, fetchRef, signal);
    } catch {
      signal?.throwIfAborted();
      // Raw transport errors may contain URLs with credentials.
      throw new Error(
        `Could not fetch "${name}" from "${remote}" within ${FETCH_MS / 1000}s. Check that the branch exists and the remote is reachable with noninteractive Git authentication.`,
      );
    }
    const commit = await this.tip(fetchRef);
    if (!commit) throw new Error(`Fetch did not provide a commit for "${name}".`);
    return { branch: name, commit };
  }

  private async fetch(remote: string, branch: string, destination: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const git = Bun.spawn(
      [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "fetch",
        "--no-tags",
        "--no-prune",
        "--no-prune-tags",
        "--no-recurse-submodules",
        "--no-auto-maintenance",
        "--no-write-fetch-head",
        "--refmap=",
        "--",
        remote,
        `refs/heads/${branch}:${destination}`,
      ],
      {
        cwd: this.directory,
        env: {
          ...gitEnvironment(),
          SSH_AUTH_SOCK: Bun.env.SSH_AUTH_SOCK,
          GIT_ASKPASS: "/dev/null",
          SSH_ASKPASS: "/dev/null",
          GCM_INTERACTIVE: "Never",
          GIT_SSH_COMMAND: "ssh -oBatchMode=yes",
        },
        detached: true,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    // A transport or credential helper can outlive Git itself. Bound the whole process group.
    const stop = () => {
      try {
        process.kill(-git.pid, "SIGKILL");
      } catch {
        /* Already exited. */
      }
    };
    const timer = setTimeout(stop, FETCH_MS);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      if ((await git.exited) !== 0) throw new Error("Fetch failed.");
      signal?.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  private tip(ref: string): Promise<string> {
    return this.git("show-ref", "--verify", "--hash", ref).catch(() => "");
  }

  /** Writes a bundle of `ref` to `file`. */
  async bundle(file: string, ref: string): Promise<void> {
    await this.git("bundle", "create", file, ref);
  }

  /** Takes `ref` from a bundle into `branch`. Git refuses anything but a fast-forward, or the checked-out branch. */
  async receive(bundle: string, ref: string, branch: string): Promise<void> {
    await this.git("fetch", bundle, `${ref}:refs/heads/${branch}`);
  }

  /** The developer's commit identity, as their own commits here use it: the repository's config, then the global one. */
  async identity(): Promise<Identity | undefined> {
    const read = (key: string) => this.git("config", "--get", key).catch(() => "");
    const [name, email] = await Promise.all([read("user.name"), read("user.email")]);
    return name && email ? { name, email } : undefined;
  }

  private async git(...args: string[]): Promise<string> {
    return (await this.run(args)).toString().trim();
  }

  private async run(args: string[], options: { env?: Record<string, string>; input?: Buffer } = {}): Promise<Buffer> {
    const git = Bun.spawn(["git", ...args], {
      cwd: this.directory,
      env: { ...gitEnvironment(), ...options.env },
      stdin: options.input ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, error, code] = await Promise.all([
      new Response(git.stdout).arrayBuffer(),
      git.stderr.text(),
      git.exited,
    ]);
    if (code !== 0) throw new Error(`git ${args[0]} failed: ${error.trim()}`);
    return Buffer.from(output);
  }
}

function gitEnvironment() {
  return { PATH: Bun.env.PATH, HOME: Bun.env.HOME, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" };
}
