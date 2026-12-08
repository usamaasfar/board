import { BoardError } from "./errors.ts";

/** Runs git in `cwd` and returns its output; a failure throws its message as a `BoardError`. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new BoardError(stderr.trim() || stdout.trim() || `git ${args[0]} failed.`);
  return stdout;
}

/** Whether the work tree at `cwd` has changes, untracked files included. */
export async function isDirty(cwd: string): Promise<boolean> {
  return (await git(cwd, "status", "--porcelain")).trim() !== "";
}
