import { BoardError } from "./errors.ts";

/** Runs a program in `cwd` and returns its output; a failure throws its message as a `BoardError`. */
export async function run(cwd: string, command: string[]): Promise<string> {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new BoardError(stderr.trim() || stdout.trim() || `${command.join(" ")} failed.`);
  return stdout;
}

/** Runs git in `cwd`. */
export function git(cwd: string, ...args: string[]): Promise<string> {
  return run(cwd, ["git", ...args]);
}

/** Whether the work tree at `cwd` has changes, untracked files included. */
export async function isDirty(cwd: string): Promise<boolean> {
  return (await git(cwd, "status", "--porcelain")).trim() !== "";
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

/** Commits everything pending in `path`, if anything is. */
export async function commitAll(path: string, message: string): Promise<void> {
  if (!(await isDirty(path))) return;
  await git(path, "add", "--all");
  await git(path, "commit", "--quiet", "--message", message);
}
