import { BoardError } from "./errors.ts";

/** Runs a program in `cwd` and returns its output; a failure throws its message as a `BoardError`. */
async function run(cwd: string, command: string[]): Promise<Uint8Array> {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new BoardError(stderr.trim() || new TextDecoder().decode(stdout).trim() || `${command.join(" ")} failed.`);
  return stdout;
}

/** Runs git in `cwd`. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return new TextDecoder().decode(await run(cwd, ["git", ...args]));
}

/**
 * A clone of `from` at `path`, on a new `branch` from `base`. Sessions commit in it from their VM, so it takes the
 * user's name and email from `from`.
 */
export async function clone(from: string, path: string, branch: string, base: string): Promise<void> {
  await git(from, "clone", "--quiet", "--no-checkout", from, path);
  await git(path, "checkout", "--quiet", "-b", branch, base);
  for (const key of ["user.name", "user.email"]) {
    const value = (await git(from, "config", "--get", key).catch(() => "")).trim();
    if (value) await git(path, "config", key, value);
  }
}

/** Whether commit `a` is `b` or an ancestor of it. */
export async function isAncestor(cwd: string, a: string, b: string): Promise<boolean> {
  return git(cwd, "merge-base", "--is-ancestor", a, b).then(
    () => true,
    () => false,
  );
}

/** Whether `name` is a branch in the repo at `cwd`. */
export async function isBranch(cwd: string, name: string): Promise<boolean> {
  return git(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`).then(
    () => true,
    () => false,
  );
}
