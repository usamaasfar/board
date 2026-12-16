import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import {
  AgentDoc,
  AssistantEntry,
  CompactionEntry,
  type ConversationId,
  type Harness,
  LiveDoc,
  type TaskGraph,
  UsageDoc,
  type UsageState,
  type WatchHandle,
} from "@earendil-works/pi-durable";
import type { Config } from "../config/schema.ts";
import type { BoardView, RoomView, SessionKey, SessionView } from "../shared/overview.ts";
import { toolCalls } from "../shared/transcript.ts";
import { observe, taskGraph } from "./observation.ts";
import type { Pages } from "./pages.ts";
import { type createRooms, EXPIRES_AFTER } from "./rooms/rooms.ts";
import { listWorkers } from "./rooms/sessions.ts";
import type { Sandboxes } from "./sandbox/sandboxes.ts";
import type { Tasks } from "./tasks.ts";

const context = BACKGROUND_CONTEXT;

/** Conversations with a run under way: live work that isn't a background reporter or transfer. */
function working(graph: TaskGraph): Set<ConversationId> {
  return new Set(Object.values(graph.tasks).flatMap((task) => (task.background ? [] : [task.conversationId])));
}

/**
 * The Board as the terminal sees it now: each room with its activity, sandbox, Git work under way, tokens and cost,
 * and each manager and worker with what it's doing, its model, context, tokens and cost. Derived on demand from
 * the rooms, the task graph, Pi's agent, live and usage documents and the sandboxes; nothing here is stored.
 */
export class Overview {
  private readonly reconfigurations = new Set<() => void>();
  /** When each working room's current stretch began. */
  private readonly workingSince = new Map<number, number>();

  constructor(
    private readonly harness: Harness,
    private readonly models: Models,
    private readonly rooms: ReturnType<typeof createRooms>,
    private readonly sandboxes: Sandboxes,
    private readonly tasks: Tasks,
    private readonly pages: Pages,
    private readonly config: () => Config,
  ) {}

  /**
   * Follows the live tasks for the Board's lifetime, so each room's working stretch is known whether or not a terminal
   * watches. Returns how to stop.
   */
  async start(): Promise<() => Promise<void>> {
    const graph = await this.harness.watchTaskGraph(context);
    await this.track(graph.value);
    // A failed read leaves the stretches as they were; the next change reads again.
    graph.start(async (call) => {
      if (call.kind === "value") await this.track(call.value).catch(() => {});
    });
    return async () => {
      await graph.stop();
    };
  }

  async board(graph?: TaskGraph): Promise<BoardView> {
    const { name, cwd, statuses, workers } = this.config();
    graph ??= await taskGraph(this.harness);
    const operations = await this.operations(graph);
    const rooms = await Promise.all(
      (await this.rooms.all()).map((room) => this.roomView(room, graph, operations.get(room.id) ?? [])),
    );
    return {
      name,
      cwd,
      statuses,
      workers: workers.map((worker) => worker.name),
      rooms,
      tasks: this.tasks.list(),
      pages: this.pages.list(),
    };
  }

  /**
   * The Board now, then after every change of its rooms, its live tasks (runs, tools, transfers: their commits also
   * record usage), its tasks and pages, its sandboxes, or its configuration.
   */
  async *watch(signal: AbortSignal): AsyncGenerator<BoardView> {
    const rooms = await this.rooms.watch();
    const graph = await this.harness.watchTaskGraph(context).catch(async (error) => {
      await rooms.stop();
      throw error;
    });
    const sources: Parameters<typeof observe>[0] = [
      rooms,
      graph as WatchHandle<unknown>,
      (changed) => this.tasks.changes.watch(changed),
      (changed) => this.pages.changes.watch(changed),
      (changed) => this.sandboxes.onChange(changed),
      (changed) => {
        this.reconfigurations.add(changed);
        return () => this.reconfigurations.delete(changed);
      },
    ];
    yield* observe(sources, () => this.board(graph.value), signal);
  }

  /** Tells the watches that `board.yaml` changed: workers, statuses and models show from the next overview. */
  reconfigured(): void {
    for (const changed of this.reconfigurations) changed();
  }

  /**
   * A room's stretch starts when it goes from idle to working, at its earliest live task's start, or now; it holds
   * while the room works and ends when it's idle. Kept in memory: a restart starts a working room's stretch again from
   * its live tasks.
   */
  private async track(graph: TaskGraph): Promise<void> {
    await Promise.all(
      (await this.rooms.all()).map(async (room) => {
        const conversations = new Set(await this.conversations(room));
        const live = Object.values(graph.tasks).filter(
          (task) => !task.background && conversations.has(task.conversationId),
        );
        if (!live.length) this.workingSince.delete(room.id);
        if (!live.length || this.workingSince.has(room.id)) return;
        const starts = await Promise.all(
          live.map(async ({ id }) => (await this.harness.getTask(id, context))?.startedAt),
        );
        const known = starts.filter((start): start is number => start !== undefined);
        this.workingSince.set(room.id, known.length ? Math.min(...known) : Date.now());
      }),
    );
  }

  /** A manager's and its workers' conversations. */
  private async conversations(room: Awaited<ReturnType<typeof this.rooms.all>>[number]): Promise<ConversationId[]> {
    const workers = await listWorkers(this.harness, room.conversationId, context);
    return [room.conversationId, ...workers.map(({ conversationId }) => conversationId)];
  }

  private async roomView(
    room: Awaited<ReturnType<typeof this.rooms.all>>[number],
    graph: TaskGraph,
    operations: string[],
  ): Promise<RoomView> {
    const sessions = await this.sessions(room, graph);
    const workingNow = sessions.some((session) => session.working);
    const workingSince = workingNow ? this.workingSince.get(room.id) : undefined;
    const costs = sessions.map((session) => session.cost);
    const sandbox = this.sandboxes.state(room.id);
    const closed = room.state !== "open";
    return {
      id: room.id,
      title: room.title,
      createdAt: room.createdAt,
      activeAt: room.activeAt,
      ...(room.closedAt !== undefined && closed && { closedAt: room.closedAt }),
      working: workingNow,
      ...(workingSince !== undefined && { workingSince }),
      branch: this.sandboxes.branch(room.id),
      ...sandbox,
      ...(room.closedAt !== undefined &&
        closed &&
        sandbox.sandbox !== "none" && { removeAt: room.closedAt + EXPIRES_AFTER }),
      operations,
      sessions,
      tokens: sessions.reduce((total, session) => total + session.tokens, 0),
      ...(costs.every((cost) => cost !== undefined) && { cost: costs.reduce((total, cost) => total + (cost ?? 0), 0) }),
    };
  }

  /** The room's manager, then its workers by number. */
  private async sessions(
    room: Awaited<ReturnType<typeof this.rooms.all>>[number],
    graph: TaskGraph,
  ): Promise<SessionView[]> {
    const busy = working(graph);
    const people: {
      key: SessionKey;
      worker: string;
      conversation: ConversationId;
      brief?: { text: string; at: number };
    }[] = [
      { key: "manager", worker: "manager", conversation: room.conversationId },
      ...(await listWorkers(this.harness, room.conversationId, context)).map(({ id, conversationId, brief }) => {
        const [number = "", ...role] = id.split("-");
        return { key: Number(number), worker: role.join("-"), conversation: conversationId, ...(brief && { brief }) };
      }),
    ];
    return Promise.all(
      people.map(async ({ key, worker, conversation, brief }) => {
        const [agent, usage] = await Promise.all([
          this.harness.snapshot(AgentDoc, conversation, context),
          this.harness.snapshot(UsageDoc, conversation, context),
        ]);
        const model = agent?.model && this.models.getModel(agent.model.provider, agent.model.modelId);
        const now = busy.has(conversation);
        return {
          key,
          worker,
          working: now,
          ...(now && { doing: await this.doing(conversation) }),
          ...(brief && { brief }),
          ...(agent?.model && { model: `${agent.model.provider}/${agent.model.modelId}` }),
          ...(agent?.thinkingLevel && { thinking: agent.thinkingLevel }),
          ...(room.state === "open" && { context: await this.contextUse(conversation, model?.contextWindow) }),
          ...modelUsage(usage),
        } satisfies SessionView;
      }),
    );
  }

  /** The Git transfers and cleanup under way in each room, from the task graph: `pull main`, `close`. */
  private async operations(graph: TaskGraph): Promise<Map<number, string[]>> {
    const operations = new Map<number, string[]>();
    for (const node of Object.values(graph.tasks)) {
      if (node.kind !== "board.transfer" && node.kind !== "board.close") continue;
      const task = await this.harness.getTask(node.id, context);
      const input = task?.input as { room: number; direction?: string; branch?: string } | undefined;
      if (!input) continue;
      const label = node.kind === "board.close" ? "close" : [input.direction, input.branch].filter(Boolean).join(" ");
      operations.set(input.room, [...(operations.get(input.room) ?? []), label]);
    }
    return operations;
  }

  /** What a busy conversation is doing now: the tool call it runs, from its newest answer, or `thinking…`. */
  private async doing(conversation: ConversationId): Promise<string> {
    const live = await this.harness.snapshot(LiveDoc, conversation, context);
    const running = live?.tools?.find((slot) => slot.status !== "done");
    if (!running) return "thinking…";
    // Its call is in the answer before the round's results.
    const { items } = (await (
      await this.harness.conversation(conversation, context)
    )?.entries({}, 20, undefined, context)) ?? { items: [] };
    return items.flatMap(toolCalls).find((call) => call.id === running.callId)?.line ?? running.name;
  }

  /**
   * Share of the context window the conversation's latest request used, from that answer's reported usage; unknown
   * before any request, and after a compaction until the next answer reports it.
   */
  private async contextUse(conversation: ConversationId, window: number | undefined): Promise<number | undefined> {
    if (!window) return undefined;
    const { items } = (await (
      await this.harness.conversation(conversation, context)
    )?.entries({}, 30, undefined, context)) ?? { items: [] };
    for (const entry of items) {
      if (CompactionEntry.is(entry)) return undefined;
      const message = entry.model?.[0];
      if (!AssistantEntry.is(entry) || message?.role !== "assistant") continue;
      const { totalTokens } = message.usage;
      return totalTokens ? Math.min(1, totalTokens / window) : undefined;
    }
    return undefined;
  }
}

/** Model tokens and dollars a conversation spent; cost is unknown before it ran or when a model has no prices. */
function modelUsage(usage: UsageState | undefined) {
  const models = Object.values(usage?.models ?? {});
  const tokens = models.reduce((sum, model) => sum + model.totalTokens, 0);
  const cost =
    !models.length || models.some((model) => model.totalTokens > 0 && model.cost.total === 0)
      ? undefined
      : models.reduce((sum, model) => sum + model.cost.total, 0);
  return { tokens, cost };
}
