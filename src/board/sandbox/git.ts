import { BoardError } from "../state.ts";

/*
 * Git on the host runs only in the developer's repo, whose configuration is theirs. A room's clone is the VM's to
 * change, its configuration included, so Git in a clone runs in its VM. Git gets only what it needs from this process's
 * environment: never the credentials the Board holds.
 */
const ENV = {
  ...Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "LANG"].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])),
  ),
  // Optional locks are off, so a read (`status`, `diff`) never writes the repo's index.
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
};

async function run(cwd: string, args: string[]) {
  const child = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: ENV });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new BoardError(stderr.trim() || `git ${args[0]} failed.`);
  return stdout;
}

/** Runs git in the repo at `cwd` and returns its output; a failure throws git's message as a `BoardError`. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return new TextDecoder().decode(await run(cwd, args));
}

/** A bundle of `revs` from the repo at `cwd`, as bytes: how commits reach a room's VM. */
export const bundle = (cwd: string, ...revs: string[]) => run(cwd, ["bundle", "create", "-", ...revs]);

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

/** A commit id as a VM reported it; anything else is refused before it reaches the repo's Git. */
export function commitId(text: string): string {
  const id = text.trim();
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(id)) throw new BoardError(`The sandbox reported "${id}" as a commit.`);
  return id;
}
