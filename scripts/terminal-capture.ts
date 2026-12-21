import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Install separately so the viewer, normal install and release never depend on the emulator.
const xterm = process.env.BOARD_XTERM;
if (!xterm)
  throw new Error("Set BOARD_XTERM to the separately installed @xterm/headless directory; see CONTRIBUTING.md");
const packageInfo = JSON.parse(await readFile(join(xterm, "package.json"), "utf8")) as { version: string };
if (packageInfo.version !== "6.0.0") throw new Error("This capture requires @xterm/headless@6.0.0");
const { Terminal } = await import(join(resolve(xterm), "lib-headless/xterm-headless.js"));
const cols = 120;
const rows = 30;
const screen = new Terminal({ cols, rows, allowProposedApi: true });
let applied = Promise.resolve();
const home = await mkdtemp(join(tmpdir(), "board-terminal-review-"));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/board") return Response.json({ name: "review-fixture" });
    if (path === "/board/overview") {
      const overview = {
        name: "review-fixture",
        cwd: "/scratch",
        statuses: [],
        workers: [],
        rooms: [],
        tasks: [],
        pages: [],
      };
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(`${JSON.stringify(overview)}\n`));
          },
        }),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    }
    return new Response("Not found", { status: 404 });
  },
});
let viewer: ReturnType<typeof Bun.spawn> | undefined;
try {
  const dir = join(home, "workspaces", "review-fixture");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "board.json"), JSON.stringify({ file: "/scratch/board.yaml", port: server.port }));
  await writeFile(join(dir, "token"), "fixture-token\n");
  viewer = Bun.spawn([process.execPath, "src/main.ts", "open", "review-fixture"], {
    cwd: resolve(import.meta.dir, ".."),
    env: { ...process.env, BOARD_HOME: home, TERM: "xterm-256color" },
    terminal: {
      cols,
      rows,
      data(_terminal, data) {
        // A write callback is the barrier between the actual PTY bytes and screen reads.
        const bytes = Uint8Array.from(data);
        applied = applied.then(() => new Promise<void>((done) => screen.write(bytes, done)));
      },
    },
  });
  const child = viewer;
  const capture = async (name: string, matches: (footer: string) => boolean) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await applied;
      const buffer = screen.buffer.active;
      const lines: string[] = Array.from(
        { length: rows },
        (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? "",
      );
      if (matches(lines[rows - 1] ?? "")) {
        console.log(`--- ${name} ---\n${lines.join("\n")}`);
        return lines[rows - 1] ?? "";
      }
      if (child.exitCode !== null) throw new Error(`Viewer exited with code ${child.exitCode}`);
      await Bun.sleep(25);
    }
    await applied;
    throw new Error(
      `Timed out waiting for ${name}: ${Array.from({ length: rows }, (_, i) => screen.buffer.active.getLine(i)?.translateToString(true)).join("\n")}`,
    );
  };
  await capture("before", (line) => line.includes("Select") && line.includes("Quit"));
  child.terminal?.write("?");
  const after = await capture("after", (line) => line.includes("Close") && line.includes("Quit"));
  if (after !== " ? / esc Close · q Quit") throw new Error(`Unexpected help footer (possibly stale): ${after}`);
} finally {
  if (viewer) {
    viewer.kill();
    const force = setTimeout(() => viewer?.kill("SIGKILL"), 1000);
    try {
      await viewer.exited;
    } finally {
      clearTimeout(force);
      viewer.terminal?.close();
    }
  }
  server.stop(true);
  screen.dispose();
  await rm(home, { recursive: true, force: true });
}
