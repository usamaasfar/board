import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Step = { name: string; waitFor: string; keys?: string };
type Scenario = { board?: { name: string; home: string }; steps: Step[] };

async function readScenario(path: string): Promise<Scenario> {
  const scenario = (await Bun.file(path).json()) as Partial<Scenario> | null;
  if (
    !Array.isArray(scenario?.steps) ||
    scenario.steps.length === 0 ||
    !scenario.steps.every(
      (step) =>
        typeof step?.name === "string" &&
        step.name.trim() &&
        typeof step.waitFor === "string" &&
        step.waitFor.trim() &&
        (step.keys === undefined || typeof step.keys === "string"),
    )
  ) {
    throw new Error("Scenario needs steps with a name, waitFor text, and optional keys string; see CONTRIBUTING.md");
  }
  const { board, steps } = scenario;
  if (
    board !== undefined &&
    !(typeof board?.name === "string" && board.name.trim() && typeof board.home === "string" && board.home.trim())
  ) {
    throw new Error("Scenario board needs a name and a disposable Board home; see CONTRIBUTING.md");
  }
  return { board, steps };
}

const scenarioPath = process.argv[2];
const helpFooter = " ? / esc Close · q Quit";
const demo: Scenario = {
  steps: [
    { name: "before", waitFor: "Select · ← Back · / Jump · ? Help · q Quit" },
    { name: "after", keys: "?", waitFor: helpFooter },
  ],
};
const scenario = scenarioPath === undefined ? demo : await readScenario(scenarioPath);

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
const fixtureName = "review-fixture";
function serveFixture() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/board") return Response.json({ name: fixtureName });
      if (path === "/board/overview") {
        const overview = {
          name: fixtureName,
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
}

let fixtureHome: string | undefined;
let fixture: ReturnType<typeof serveFixture> | undefined;
let viewer: ReturnType<typeof Bun.spawn> | undefined;
try {
  let board = scenario.board;
  if (!board) {
    fixtureHome = await mkdtemp(join(tmpdir(), "board-terminal-review-"));
    fixture = serveFixture();
    const dir = join(fixtureHome, "workspaces", fixtureName);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "board.json"), JSON.stringify({ file: "/scratch/board.yaml", port: fixture.port }));
    await writeFile(join(dir, "token"), "fixture-token\n");
    board = { name: fixtureName, home: fixtureHome };
  }
  viewer = Bun.spawn([process.execPath, "src/main.ts", "open", board.name], {
    cwd: resolve(import.meta.dir, ".."),
    env: { ...process.env, BOARD_HOME: resolve(board.home), TERM: "xterm-256color" },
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
  const visibleRows = (): string[] => {
    const buffer = screen.buffer.active;
    return Array.from({ length: rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? "");
  };
  const capture = async ({ name, waitFor, keys }: Step) => {
    if (keys !== undefined) child.terminal?.write(keys);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await applied;
      const lines = visibleRows();
      if (lines.some((line) => line.includes(waitFor))) {
        console.log(`--- ${name} ---\n${lines.join("\n")}`);
        return lines;
      }
      if (child.exitCode !== null) throw new Error(`Viewer exited with code ${child.exitCode}`);
      await Bun.sleep(25);
    }
    await applied;
    throw new Error(`Timed out waiting for ${JSON.stringify(waitFor)} (${name})\n${visibleRows().join("\n")}`);
  };
  for (const step of scenario.steps) {
    const lines = await capture(step);
    if (scenario === demo && step.name === "after" && lines.at(-1) !== helpFooter) {
      throw new Error(`Unexpected help footer (possibly stale): ${lines.at(-1)}`);
    }
  }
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
  fixture?.stop(true);
  screen.dispose();
  if (fixtureHome) await rm(fixtureHome, { recursive: true, force: true });
}
