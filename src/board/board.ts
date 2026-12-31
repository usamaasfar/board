import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { InMemoryModelsStore } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, type Harness, type Report } from "@earendil-works/pi-durable";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import type { BoardPaths } from "../config/paths.ts";
import type { Config, Worker } from "../config/schema.ts";
import type { Auth } from "../integrations/auth.ts";
import { checkModels, loadModels, refreshModels, splitModel } from "../integrations/models.ts";
import type { Author } from "../shared/author.ts";
import { invalidSkill, skillPath } from "../shared/pages.ts";
import { openDatabase } from "./database.ts";
import { createExtensions } from "./extensions/index.ts";
import { McpServers } from "./extensions/mcp.ts";
import { missingPageWarnings } from "./extensions/roles.ts";
import { managerExtensionSelection, reconcileExtensionSelection } from "./extensions/selection.ts";
import { openHarness } from "./harness.ts";
import { Overview } from "./overview.ts";
import { Pages } from "./pages.ts";
import { createCloseTask } from "./rooms/close.ts";
import { watchTranscript } from "./rooms/history.ts";
import { reporterTasks } from "./rooms/reporter.ts";
import { createRooms, createStartTask } from "./rooms/rooms.ts";
import { reconcileWorkers } from "./rooms/sessions.ts";
import { sandboxEnv } from "./sandbox/env.ts";
import { createMicrosandbox } from "./sandbox/microsandbox.ts";
import { BOARD_IDENTITY, Repository, type RoomBase, type RoomSeed } from "./sandbox/repository.ts";
import { Sandboxes } from "./sandbox/sandboxes.ts";
import { createTransferTask } from "./sandbox/transfer.ts";
import { Tasks } from "./tasks.ts";

export type Board = Awaited<ReturnType<typeof openBoard>>;

const HOUR = 60 * 60 * 1000;

const modelSetting = ({ name, model, thinking }: Worker) => ({ name, model, thinking });

/**
 * Logs a failure Pi Durable reports without failing the operation: a faulted or interrupted task, a failed storage
 * call, a throwing hook or listener. Its error names what happened and where; the Board's log keeps it.
 */
function logReport(report: Report): void {
  const task = "task" in report && report.task ? ` ${report.task.kind} #${report.task.id}` : "";
  const extension = "extension" in report && report.extension ? ` in ${report.extension}` : "";
  const reason = "reason" in report && report.reason ? ` (${report.reason})` : "";
  const message = report.error instanceof Error ? report.error.message : String(report.error);
  console.error(`Board: ${report.kind}${reason}${task}${extension}: ${message}`);
}

/** Opens one Board's storage, installs what its conversations run with, and resumes unfinished work. */
export async function openBoard(initial: Config, paths: BoardPaths, auth: Auth) {
  // Validation and the live collection share pi-ai's cache, not provider instances.
  const catalogs = new InMemoryModelsStore();
  const models = loadModels(auth, catalogs);
  const problems = await checkModels(models, [initial.manager, ...initial.workers]);
  if (problems.length) throw new Error(problems.join("\n"));

  // The server holds the workspace lock before anything is opened.
  await using stack = new AsyncDisposableStack();
  const db = stack.adopt(openDatabase(paths.data), (database) => database.close());

  // What `reload` replaces. Everything reads it when it needs it, so a reload applies from the next request.
  let config = initial;
  const tasks = new Tasks(db, () => config.statuses);
  const pages = new Pages(db);
  const warnings = () =>
    missingPageWarnings(
      [config.manager, ...config.workers],
      pages.list().map(({ path }) => path),
    );
  for (const warning of warnings()) console.warn(warning);
  const makeExtensions = (manager: Worker, roles: readonly Worker[]) =>
    createExtensions(
      manager,
      roles,
      () => config.workers,
      tasks,
      pages,
      () => harness,
    );
  let extensions = makeExtensions(config.manager, config.workers);

  const repository = new Repository(config.cwd);
  const identity = await repository.identity();
  const author = identity ?? BOARD_IDENTITY;
  const sandboxes = new Sandboxes(
    createMicrosandbox(),
    repository,
    paths.clones,
    () => config.sandbox,
    config.name,
    author,
    (room): Promise<{ base: RoomBase | null; seed: RoomSeed | null }> => rooms.pins(room),
    (room) => rooms.state(room),
  );
  stack.defer(() => sandboxes.close());
  const transfer = createTransferTask(sandboxes);
  const close = createCloseTask(sandboxes);
  const start = createStartTask(sandboxes);

  const registry = createRegistry();
  // The MCP servers `board.yaml` gives workers: connected now, so a missing sign-in stops the start, not a worker.
  const mcp = await McpServers.connect(initial.mcp, auth, registry);
  stack.defer(() => mcp.close());
  for (const extension of [
    CodingTools,
    extensions.workspace,
    extensions.manager,
    ...extensions.roles,
    reporterTasks,
    defineExtension({ name: "board-rooms", tasks: [start] }),
    defineExtension({ name: "board-jobs", tasks: [transfer, close] }),
  ]) {
    registry.install(extension);
  }

  const harness: Harness = stack.adopt(
    await openHarness(paths.durable, {
      models,
      registry,
      env: sandboxEnv(sandboxes, (room) => rooms.state(room)),
      settings: () => ({ extensions: [CodingTools, extensions.workspace] }),
      onReport: logReport,
    }),
    (opened) => opened.close(BACKGROUND_CONTEXT),
  );

  const rooms = createRooms(
    harness,
    () => {
      const { model, thinking } = config.manager;
      const [provider, modelId] = splitModel(model);
      return {
        model: { provider, modelId },
        thinkingLevel: thinking,
        // The manager's own MCP servers come with it, as a worker's come with its role.
        extensions: managerExtensionSelection(config.manager),
      };
    },
    { sandboxes, transfer, close, start },
  );

  sandboxes.keepWhileBusy((room) => rooms.busy(room));
  const view = new Overview(harness, models, rooms, sandboxes, tasks, pages, () => config);
  stack.defer(await view.start());

  /** Existing managers and workers follow the extension grants of `config`, one commit where changed. */
  async function reconcileExtensions(): Promise<void> {
    const manager = managerExtensionSelection(config.manager);
    for (const room of await rooms.all()) {
      await reconcileExtensionSelection(harness, room.conversationId, manager, BACKGROUND_CONTEXT);
      await reconcileWorkers(harness, room.conversationId, config.workers, BACKGROUND_CONTEXT);
    }
  }

  await reconcileExtensions();
  await sandboxes.reapSeeds(new Set((await rooms.all()).flatMap(({ seed }) => (seed ? [seed.id] : []))));
  harness.resume();
  await rooms.expire();
  const expiry = setInterval(() => void rooms.expire().catch(() => {}), HOUR);
  stack.defer(() => clearInterval(expiry));

  /** Applies a changed `board.yaml`, or changes nothing and says why. Reloads apply one at a time. */
  async function apply(next: Config): Promise<void> {
    if (next.name !== config.name || next.cwd !== config.cwd) throw new Error("A changed name or cwd needs a restart.");
    const kept = new Set(next.statuses.map(({ name }) => name));
    for (const task of tasks.list()) {
      if (!kept.has(task.status))
        throw new Error(`Status "${task.status}" still has tasks, such as ${task.id}. Move them first.`);
    }

    // A skill a role lists must be valid when its page exists; a missing page is warned about instead.
    const list = pages.list();
    for (const worker of [next.manager, ...next.workers]) {
      for (const skill of worker.skills) {
        const path = skillPath(skill);
        const page = list.find((candidate) => candidate.path === path);
        if (!page) continue;
        const why = invalidSkill(page);
        if (why) throw new Error(`${path} ${why}.`);
      }
    }

    const workers = [next.manager, ...next.workers];
    const problems = await checkModels(loadModels(auth, catalogs), workers);
    if (problems.length) throw new Error(problems.join("\n"));

    const replaced = makeExtensions(next.manager, next.workers);
    await refreshModels(models, workers);
    await mcp.update(next.mcp);
    const removed = extensions.roles.filter(({ name }) => !replaced.roles.some((role) => role.name === name));
    for (const extension of [replaced.workspace, replaced.manager, ...replaced.roles]) registry.install(extension);
    for (const extension of removed) registry.uninstall(extension);
    extensions = replaced;
    // Conversations created from here read the new config; existing ones are reconciled against it next.
    config = next;
    // Commits admitted before the switch publish before reconciliation snapshots Rooms and Workers.
    await harness.commit(() => {}, BACKGROUND_CONTEXT);
    await reconcileExtensions();
    view.reconfigured();
    for (const warning of warnings()) console.warn(warning);
  }
  let reloading: Promise<void> = Promise.resolve();

  const opened = stack.move();
  return {
    /** The settings currently applied to new rooms and sessions. */
    modelSettings: () => ({ manager: modelSetting(config.manager), workers: config.workers.map(modelSetting) }),
    /** Configured pages that don't exist now, one warning for each affected participant. */
    warnings,
    rooms,
    tasks,
    pages,
    sandboxes,
    /** Who rooms' commits are by, read when the Board opened: the developer's Git identity, or Board's without one. */
    author: { ...author, fromGit: identity !== undefined } satisfies Author,
    /** The Board as the terminal follows it: now, then after every change. */
    watch: (signal: AbortSignal) => view.watch(signal),
    /** A manager's or worker's conversation as the terminal follows it. */
    async transcript(room: number, session: "manager" | number, signal: AbortSignal) {
      const { conversationId, worker } = await rooms.conversation(room, session);
      return watchTranscript(harness, conversationId, worker, signal, { pending: session === "manager" });
    },
    /** What is on the Board now, for coding agents. */
    overview: async () => ({
      rooms: await rooms.list(),
      tasks: tasks.list().map(({ id, status, title }) => ({ id, status, title })),
      pages: pages.list(),
    }),
    reload(next: Config): Promise<void> {
      const reload = reloading.then(() => apply(next));
      reloading = reload.catch(() => {});
      return reload;
    },
    close: () => opened.disposeAsync(),
  };
}
