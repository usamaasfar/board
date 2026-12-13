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
  return { stdout, error: stderr.trim(), code };
}

async function checked(cwd: string, args: string[]) {
  const { stdout, error, code } = await run(cwd, args);
  if (code !== 0) throw new BoardError(error || `git ${args[0]} failed.`);
  return stdout;
}

/** Runs git in the repo at `cwd` and returns its output; a failure throws git's message as a `BoardError`. */
export async function git(cwd: string, ...args: string[]): Promise<string> {
  return new TextDecoder().decode(await checked(cwd, args));
}

/** A bundle of `revs` from the repo at `cwd`, as bytes: how commits reach a room's VM. */
export const bundle = (cwd: string, ...revs: string[]) => checked(cwd, ["bundle", "create", "-", ...revs]);

export class NonFastForward extends BoardError {}

/** Let Git update the branch, checking ancestry only for a ref update it reports as rejected. */
export async function fetchBranch(cwd: string, source: string, from: string, ref: string): Promise<void> {
  const { stdout, error, code } = await run(cwd, [
    "fetch",
    "--porcelain",
    "--no-recurse-submodules",
    source,
    `${from}:${ref}`,
  ]);
  if (code === 0) return;
  for (const line of new TextDecoder().decode(stdout).split("\n")) {
    const [flag, before, after, dest] = line.split(" ");
    if (flag !== "!" || dest !== ref || !before || !after || /^0+$/.test(before)) continue;
    // Porcelain's ! also covers lock failures. Exit 1 from merge-base means non-ancestor; other errors don't.
    if ((await run(cwd, ["merge-base", "--is-ancestor", before, after])).code === 1)
      throw new NonFastForward(`${ref.slice("refs/heads/".length)} has commits the room doesn't have.`);
  }
  throw new BoardError(error || `Git refused to update ${ref}.`);
}

/** `git` that answers undefined instead of failing: for questions like "does this ref exist". */
export const gitMaybe = (cwd: string, ...args: string[]) => git(cwd, ...args).catch(() => undefined);

/** The host Git must support fetch --porcelain before any room can depend on it to preserve work. */
export async function requireHostGit(): Promise<void> {
  const version = (await gitMaybe(process.cwd(), "--version"))?.trim();
  const [, major, minor] = version?.match(/^git version (\d+)\.(\d+)/) ?? [];
  if (major && minor && (Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 41))) return;
  throw new BoardError(
    `Board needs Git 2.41 or later on the host (found ${version ?? "no working git"}). Install or upgrade Git, put it on PATH, and start Board again.`,
  );
}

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
