import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const main = resolve(import.meta.dir, "../../src/main.ts");

async function withHome(
  check: (
    run: (...args: string[]) => Promise<{ stdout: string; stderr: string; code: number }>,
    home: string,
  ) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), "board-entrypoint-"));
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, main, ...args], {
      env: { PATH: process.env.PATH ?? "", HOME: home, BOARD_HOME: join(home, "board") },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, code };
  };
  try {
    await check(run, home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("bare invocation shows help without the internal serve command", async () => {
  await withHome(async (run) => {
    const bare = await run();
    const help = await run("--help");
    expect(bare.code).toBe(0);
    expect(bare.stderr).toBe("");
    expect(bare.stdout).toBe(help.stdout);
    expect(help.code).toBe(0);
    expect(bare.stdout).toContain("start");
    expect(bare.stdout).toContain("restart");
    expect(bare.stdout).not.toMatch(/\bserve\b/);
  });
});

test("command help and unknown commands", async () => {
  await withHome(async (run) => {
    const help = await run("start", "--help");
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("board start");
    expect(help.stdout).toContain("board.yaml");
    const unknown = await run("not-a-command");
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toBe("");
    expect(Bun.stripANSI(unknown.stderr).trim()).toBe("board: Unknown command not-a-command");
  });
});

test("open distinguishes no running Boards from an explicit missing name", async () => {
  await withHome(async (run) => {
    const empty = await run("open");
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain("board start <path>");
    const missing = await run("open", "missing");
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('No Board "missing"');
  });
});

test("reload --all reports every stopped registration", async () => {
  await withHome(async (run, home) => {
    for (const [name, port] of [
      ["alpha", 7373],
      ["beta", 7374],
    ] as const) {
      const dir = join(home, "board", "workspaces", name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "board.json"), JSON.stringify({ file: join(home, `${name}.yaml`), port }));
    }
    const result = await run("reload", "--all");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("alpha: isn't running");
    expect(result.stderr).toContain("beta: isn't running");
  });
});
