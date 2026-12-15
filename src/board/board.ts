import { mkdir, realpath } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { Config, Worker } from "../config/config.ts";
import type { BoardPaths } from "../config/paths.ts";
import { Auth } from "../integrations/auth.ts";
import { loadModels, modelProblems } from "../integrations/models.ts";
import { managerExtension } from "./extensions/manager.ts";
import { McpServers } from "./extensions/mcp.ts";
import { skillsExtension } from "./extensions/skills.ts";
import { WORKSPACE, workspaceExtension } from "./extensions/tools.ts";
import { Overview } from "./overview.ts";
import { migratePages, Pages } from "./pages.ts";
import { History } from "./rooms/history.ts";
import { imageFitter } from "./rooms/images.ts";
import { Anchor, reporter } from "./rooms/reporter.ts";
import { Rooms } from "./rooms/rooms.ts";
import { regrant, Sessions } from "./rooms/sessions.ts";
import { requireHostGit } from "./sandbox/git.ts";
import { sandboxOperation } from "./sandbox/operations.ts";
import { Sandboxes } from "./sandbox/sandboxes.ts";
import { BoardError, readState, whoIs } from "./state.ts";
import { Tasks } from "./tasks.ts";

const context = BACKGROUND_CONTEXT;
const DAY = 24 * 60 * 60 * 1000;

/**
 * One Board: its Harness, where every room's manager and every session is a conversation, and the
 * capabilities that own them. MCP and the private streams use the capabilities; this only opens, reconfigures and
 * closes them together.
 */
export class Board {
  private constructor(
    /** `board.yaml` as it applies now: every capability reads it through `config()`, so a reload reaches them all. */
    private readonly settings: { config: Config },
    private readonly harness: Harness,
    private readonly models: Models,
    private readonly mcp: McpServers,
    readonly rooms: Rooms,
    readonly history: History,
    readonly overview: Overview,
    readonly tasks: Tasks,
    readonly pages: Pages,
    readonly sandboxes: Sandboxes,
  ) {}

  private readonly sweeper = setInterval(() => this.sweep(), DAY);
  private sweeping = Promise.resolve();
  private reloading = Promise.resolve();

  get config(): Config {
    return this.settings.config;
  }

  /**
   * Opens the Board of `config`. Every extension is installed before pending work resumes, and a room whose first
   * message wasn't admitted yet gets it. Throws what keeps it from running: Git, a sign-in, an MCP server.
   */
  static async open(initial: Config, paths: BoardPaths): Promise<Board> {
    await requireHostGit();
    const settings = { config: initial };
    const config = () => settings.config;
    const auth = new Auth(paths.auth);
    const models = loadModels(auth);
    await checkModels(models, initial);

    const registry = createRegistry();
    const mcp = await McpServers.connect(initial.mcp, auth, registry);
    await mkdir(paths.clones, { recursive: true });
    const sandboxes = new Sandboxes(await realpath(paths.clones), initial.cwd, () => config().sandbox);
    const images = await createNodePiImages();
    const coding = createCodingTools({ images });
    const fit = createFitImagesExtension(images);
    registry.install(coding);
    registry.install(fit);

    const harness = await Harness.open(
      await openNodeSqliteStorage(paths.database),
      {
        models,
        registry,
        identity: { attribution: { name: "Board", url: "https://github.com/usamaasfar/board" } },
        // Every conversation runs with these; `workerConversation` adds a manager's, a worker's skills and MCP servers.
        // Board's own extension is named here and installed below, before scheduling resumes.
        settings: { extensions: [coding, fit, { name: WORKSPACE }] },
        env: async ({ conversationId, read }) => {
          const who = whoIs(await readState(read), conversationId);
          return who && sandboxes.env(who.room);
        },
        onReport: (report) => console.error(`[${report.kind}]`, report.error),
      },
      context,
    );
    // The Board's own conversation owns its sandbox operations, outside every room's abort.
    await harness.root(context);
    await migratePages(harness);

    const fitImages = imageFitter(models, images);
    const history = new History(harness);
    const pages = new Pages(harness);
    const tasks = new Tasks(harness, () => config().statuses);
    const overview = new Overview(harness, models, sandboxes, config, pages);
    const operation = sandboxOperation(sandboxes);
    const report = reporter(history, fitImages, config);
    const rooms = new Rooms(harness, config, fitImages, operation);
    const sessions = new Sessions(harness, report, config);
    registry.install(workspaceExtension({ config, pages, tasks, sandboxes, durable: [Anchor, report, operation] }));
    registry.install(managerExtension({ config, rooms, sessions, overview, pages }));
    registry.install(skillsExtension(config, pages));

    await regrant(harness, initial);
    await rooms.recover();
    harness.resume();

    // Every room's sandbox is known before the Board is ready; removing expired ones can take longer.
    const { rooms: all } = await readState(harness);
    await Promise.all(all.map((room) => sandboxes.refresh(room)));
    const board = new Board(settings, harness, models, mcp, rooms, history, overview, tasks, pages, sandboxes);
    board.sweep();
    return board;
  }

  /** Stops scheduling and closes storage: pending work stays pending until the Board opens again. */
  async close(): Promise<void> {
    clearInterval(this.sweeper);
    await this.sweeping;
    await this.harness.close(context);
    await this.mcp.close();
  }

  /** Removes the sandboxes of rooms closed for 32 days, a sweep at a time: closing waits for the one under way. */
  private sweep(): void {
    this.sweeping = this.sweeping
      .then(async () => this.sandboxes.sweep((await readState(this.harness)).rooms))
      .catch((error) => console.error(`Sweeping sandboxes: ${error instanceof Error ? error.message : error}`));
  }

  /**
   * Applies a changed `board.yaml`, or throws why it can't and keeps the old one. The new MCP servers connect first
   * and the providers must be signed in, so a failure changes nothing. Returns what changed.
   */
  reload(config: Config): Promise<string[]> {
    // One at a time: each starts from what the last one left.
    const reloaded = this.reloading.then(async () => {
      const old = this.config;
      if (config.name !== old.name) throw new BoardError(`The name changed to "${config.name}": that's another Board.`);
      if (config.cwd !== old.cwd) throw new BoardError("cwd changed: board restart applies it.");
      await checkModels(this.models, config);
      await this.mcp.update(config.mcp);
      this.settings.config = config;
      await regrant(this.harness, config);
      this.overview.reconfigured();
      return describeChanges(old, config);
    });
    this.reloading = reloaded.then(
      () => {},
      () => {},
    );
    return reloaded;
  }
}

/** Refuses a configuration whose workers can't run: an unknown model, a provider that isn't signed in. */
async function checkModels(models: Models, config: Config): Promise<void> {
  const problems = await modelProblems(models, [config.manager, ...config.workers]);
  if (problems.length) throw new BoardError(problems.join("\n"));
}

/** What a reload changed, and when each change applies. */
function describeChanges(old: Config, next: Config): string[] {
  const changes: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const byName = (workers: Worker[]) => new Map(workers.map((worker) => [worker.name, worker]));
  const before = byName([old.manager, ...old.workers]);
  const after = byName([next.manager, ...next.workers]);
  for (const [name, worker] of after) {
    const was = before.get(name);
    if (!was) changes.push(`${name}: new worker, for new sessions.`);
    else {
      if (was.model !== worker.model || was.thinking !== worker.thinking)
        changes.push(
          `${name}: ${worker.model} (${worker.thinking}) for new ${name === "manager" ? "rooms" : "sessions"}.`,
        );
      const { model: _m, thinking: _t, ...rest } = worker;
      const { model: _wm, thinking: _wt, ...wasRest } = was;
      if (!same(rest, wasRest)) changes.push(`${name}: role, instructions, skills or MCP, from its next request.`);
    }
  }
  for (const name of before.keys()) if (!after.has(name)) changes.push(`${name}: removed; its sessions keep running.`);
  if (!same(old.statuses, next.statuses)) changes.push("statuses: now.");
  if (!same(old.sandbox, next.sandbox)) changes.push("sandbox: from each room's next VM.");
  if (!same(old.mcp, next.mcp)) changes.push("MCP servers: connected now.");
  return changes;
}
