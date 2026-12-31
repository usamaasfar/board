import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const COMMAND_TIMEOUT_MS = 10_000;
const INSTALLER = join(import.meta.dir, "..", "..", "install.sh");

function releasePlatform(): string {
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64";
  if (process.platform === "linux" && process.arch === "arm64") return "linux-arm64";
  if (process.platform === "darwin" && process.arch === "arm64") return "darwin-arm64";
  throw new Error(`install tests need a platform install.sh supports, not ${process.platform}-${process.arch}.`);
}

const ARCHIVE = `board-${releasePlatform()}.tar.gz`;

type CommandResult = { exitCode: number; stdout: string; stderr: string };
type RunEnv = Record<string, string | undefined>;

async function run(argv: string[], env: RunEnv = process.env): Promise<CommandResult> {
  const child = Bun.spawn(argv, { env, stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, COMMAND_TIMEOUT_MS);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (timedOut) {
      throw new Error(`Command timed out after ${COMMAND_TIMEOUT_MS}ms: ${argv.join(" ")}\n${stdout}\n${stderr}`);
    }
    return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
  } finally {
    clearTimeout(timer);
  }
}

function expectExit(result: CommandResult, expected: number, action: string): void {
  if (result.exitCode !== expected) {
    throw new Error(
      `${action} exited ${result.exitCode}, expected ${expected}.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
}

function boardScript(version: string): string {
  return `#!/bin/sh
if [ "\${1:-}" = "version" ]; then
  printf '%s\\n' '${version}'
  exit 0
fi
printf 'fixture board: unsupported command: %s\\n' "$*" >&2
exit 1
`;
}

type Release = { archive: Uint8Array; checksum: string; corrupt: boolean };
type InstallFixture = {
  install: string;
  release(version: string, options?: { corrupt?: boolean; bytes?: Uint8Array }): Promise<void>;
  setLatest(version: string): void;
  runInstaller(args?: string[]): Promise<CommandResult>;
  activeVersion(): Promise<string>;
  [Symbol.asyncDispose](): Promise<void>;
};

function corruptArchive(bytes: Uint8Array): Uint8Array {
  const copy = bytes.slice();
  copy[0] = (copy[0] ?? 0) ^ 0xff;
  return copy;
}

async function createFixture(): Promise<InstallFixture> {
  const caseDir = await mkdtemp(join(tmpdir(), "board-install-test-"));
  const home = join(caseDir, "home");
  const temp = join(caseDir, "tmp");
  const install = join(caseDir, "install");
  const releases = new Map<string, Release>();
  let latest = "";
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    await mkdir(home, { recursive: true });
    await mkdir(temp, { recursive: true });
    const listening = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/releases/latest") {
          return latest ? Response.json({ tag_name: `v${latest}` }) : new Response("not found", { status: 404 });
        }
        if (url.pathname === "/releases") {
          return latest ? Response.json([{ tag_name: `v${latest}` }]) : new Response("not found", { status: 404 });
        }
        const match = /^\/download\/v([^/]+)\/([^/]+)$/.exec(url.pathname);
        const version = match?.[1];
        const file = match?.[2];
        const release = version ? releases.get(version) : undefined;
        if (!release) return new Response("not found", { status: 404 });
        if (file === ARCHIVE) return new Response(release.corrupt ? corruptArchive(release.archive) : release.archive);
        if (file === "checksums.txt") return new Response(`${release.checksum}  ${ARCHIVE}\n`);
        return new Response("not found", { status: 404 });
      },
    });
    server = listening;
    const base = `http://127.0.0.1:${listening.port}`;
    const env: RunEnv = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: home,
      TMPDIR: temp,
      BOARD_INSTALL: install,
      BOARD_RELEASES_API: `${base}/releases`,
      BOARD_RELEASES: `${base}/download`,
      BOARD_NO_MODIFY_PATH: "1",
    };

    const fixture: InstallFixture = {
      install,
      async release(version, options = {}) {
        let archive: Uint8Array;
        if (options.bytes) archive = options.bytes;
        else {
          const releaseDir = join(caseDir, "releases", version);
          await mkdir(releaseDir, { recursive: true });
          const board = join(releaseDir, "board");
          await writeFile(board, boardScript(version), { mode: 0o755 });
          await chmod(board, 0o755);
          const archivePath = join(releaseDir, ARCHIVE);
          const tar = await run(["tar", "czf", archivePath, "-C", releaseDir, "board"]);
          expectExit(tar, 0, `creating release archive ${version}`);
          archive = new Uint8Array(await Bun.file(archivePath).arrayBuffer());
        }
        releases.set(version, {
          archive,
          checksum: createHash("sha256").update(archive).digest("hex"),
          corrupt: options.corrupt === true,
        });
      },
      setLatest(version) {
        latest = version;
      },
      runInstaller(args = []) {
        return run(["sh", INSTALLER, ...args], env);
      },
      async activeVersion() {
        const result = await run([join(install, "bin", "board"), "version"], env);
        expectExit(result, 0, "installed board version");
        return result.stdout;
      },
      async [Symbol.asyncDispose]() {
        await server?.stop(true);
        await rm(caseDir, { recursive: true, force: true });
      },
    };
    return fixture;
  } catch (error) {
    await server?.stop(true);
    await rm(caseDir, { recursive: true, force: true });
    throw error;
  }
}

describe("install.sh", () => {
  setDefaultTimeout(30_000);

  test("fresh install and normal upgrade activate the right version", async () => {
    // Arrange: two local releases, with 1.0.0 newest.
    await using fixture = await createFixture();
    await fixture.release("1.0.0");
    await fixture.release("1.1.0");
    fixture.setLatest("1.0.0");

    // Act: install with no version, as setup does.
    const fresh = await fixture.runInstaller();

    // Assert: the installer activates latest and leaves only that version.
    expectExit(fresh, 0, "fresh install");
    expect(fresh.stdout).toContain("Installed board 1.0.0");
    expect(await fixture.activeVersion()).toBe("1.0.0");
    expect(await readdir(join(fixture.install, "versions"))).toEqual(["1.0.0"]);

    // Act: publish 1.1.0 as latest and run the installer again, as a normal upgrade does.
    fixture.setLatest("1.1.0");
    const upgrade = await fixture.runInstaller();

    // Assert: the CLI switches to 1.1.0 and removes the replaced version.
    expectExit(upgrade, 0, "upgrade install");
    expect(upgrade.stdout).toContain("Installed board 1.1.0");
    expect(await fixture.activeVersion()).toBe("1.1.0");
    expect(await readdir(join(fixture.install, "versions"))).toEqual(["1.1.0"]);
  });

  test("a missing download leaves the previous install usable", async () => {
    // Arrange: install 1.0.0.
    await using fixture = await createFixture();
    await fixture.release("1.0.0");
    fixture.setLatest("1.0.0");
    expectExit(await fixture.runInstaller(), 0, "initial install");
    expect(await fixture.activeVersion()).toBe("1.0.0");

    // Act: latest names a release whose archive is missing.
    fixture.setLatest("9.9.9");
    const missing = await fixture.runInstaller();

    // Assert: the failed download is reported and 1.0.0 still runs.
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("can't download board 9.9.9: is it a release?");
    expect(await fixture.activeVersion()).toBe("1.0.0");
    expect(await readdir(join(fixture.install, "versions"))).toEqual(["1.0.0"]);
  });

  test("a corrupt download leaves the previous install usable", async () => {
    // Arrange: install 1.0.0.
    await using fixture = await createFixture();
    await fixture.release("1.0.0");
    fixture.setLatest("1.0.0");
    expectExit(await fixture.runInstaller(), 0, "initial install");
    expect(await fixture.activeVersion()).toBe("1.0.0");

    // Act: latest release serves an archive that doesn't match its checksum.
    await fixture.release("1.1.0", { corrupt: true });
    fixture.setLatest("1.1.0");
    const corrupt = await fixture.runInstaller();

    // Assert: the checksum failure is reported and 1.0.0 still runs.
    expect(corrupt.exitCode).toBe(1);
    expect(corrupt.stderr).toContain("the download doesn't match its checksum; nothing was installed.");
    expect(await fixture.activeVersion()).toBe("1.0.0");
    expect(await readdir(join(fixture.install, "versions"))).toEqual(["1.0.0"]);
  });

  test("a failed unpack leaves the previous install usable and no staging directory", async () => {
    // Arrange: install 1.0.0.
    await using fixture = await createFixture();
    await fixture.release("1.0.0");
    fixture.setLatest("1.0.0");
    expectExit(await fixture.runInstaller(), 0, "initial install");

    // Act: latest release serves a file whose checksum matches but which isn't an archive.
    await fixture.release("1.1.0", { bytes: new TextEncoder().encode("not a tar archive") });
    fixture.setLatest("1.1.0");
    const broken = await fixture.runInstaller();

    // Assert: the failure is reported, 1.0.0 still runs and no hidden staging directory is left.
    expect(broken.exitCode).toBe(1);
    expect(broken.stderr).toContain("can't unpack board 1.1.0; nothing was installed.");
    expect(await fixture.activeVersion()).toBe("1.0.0");
    expect(await readdir(join(fixture.install, "versions"))).toEqual(["1.0.0"]);
  });

  test("rollback activates the requested old version", async () => {
    // Arrange: install 1.1.0 while 1.0.0 is still a published release.
    await using fixture = await createFixture();
    await fixture.release("1.0.0");
    await fixture.release("1.1.0");
    fixture.setLatest("1.1.0");
    expectExit(await fixture.runInstaller(), 0, "initial install");
    expect(await fixture.activeVersion()).toBe("1.1.0");

    // Act: request the older release by version, as `board update <version>` does.
    const rollback = await fixture.runInstaller(["1.0.0"]);

    // Assert: 1.0.0 is downloaded again and becomes the active CLI version.
    expectExit(rollback, 0, "rollback install");
    expect(rollback.stdout).toContain("Installed board 1.0.0");
    expect(await fixture.activeVersion()).toBe("1.0.0");
    expect(await readdir(join(fixture.install, "versions"))).toEqual(["1.0.0"]);
  });
});
