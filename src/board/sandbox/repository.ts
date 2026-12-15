/** A branch name that is safe to put in a Git command or a shell script. */
export function checkBranch(name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) throw new Error(`"${name}" isn't a branch name.`);
  return name;
}

/** The developer's repository. Git runs on it here, on the host, with none of the Board's credentials. */
export class Repository {
  constructor(private readonly directory: string) {}

  /** Writes a bundle of `ref`, the current commit by default, to `file`. */
  async bundle(file: string, ref = "HEAD"): Promise<void> {
    await this.git("bundle", "create", file, ref);
  }

  /** Takes `ref` from a bundle into `branch`. Git refuses anything but a fast-forward, or the checked-out branch. */
  async receive(bundle: string, ref: string, branch: string): Promise<void> {
    await this.git("fetch", bundle, `${ref}:refs/heads/${branch}`);
  }

  private async git(...args: string[]): Promise<string> {
    const git = Bun.spawn(["git", ...args], {
      cwd: this.directory,
      env: { PATH: Bun.env.PATH, GIT_TERMINAL_PROMPT: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [output, error, code] = await Promise.all([git.stdout.text(), git.stderr.text(), git.exited]);
    if (code !== 0) throw new Error(`git ${args[0]} failed: ${error.trim()}`);
    return output.trim();
  }
}
