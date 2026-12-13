import { BoardError } from "../state.ts";

/**
 * Runs git in `cwd` and returns its output; a failure throws git's message as a `BoardError`. Optional locks are off,
 * so a read (`status`, `diff`) never writes the index of a clone or of the developer's repo.
 */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new BoardError(stderr.trim() || stdout.trim() || `git ${args[0]} failed.`);
  return stdout;
}

/** `git` that answers undefined instead of failing: for questions like "does this ref exist". */
export const gitMaybe = (cwd: string, ...args: string[]) => git(cwd, ...args).catch(() => undefined);

/** Whether commit `a` is `b` or an ancestor of it. */
export async function isAncestor(cwd: string, a: string, b: string): Promise<boolean> {
  return (await gitMaybe(cwd, "merge-base", "--is-ancestor", a, b)) !== undefined;
}

/** The commit `ref` names in `cwd`, if it names one. */
export async function commitOf(cwd: string, ref: string): Promise<string | undefined> {
  return (await gitMaybe(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`))?.trim() || undefined;
}
