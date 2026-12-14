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
} from "@earendil-works/pi-durable";
import type { Config } from "../config/config.ts";
import type { BoardView, RoomView, SessionKey, SessionView } from "../shared/overview.ts";
import { toolCalls } from "../shared/transcript.ts";
import { observe, taskGraph } from "./observation.ts";
import { type Pages, PagesDoc } from "./pages.ts";
import { OPERATION, type Operation, operationLabel } from "./sandbox/operations.ts";
import type { Sandboxes } from "./sandbox/sandboxes.ts";
import { openConversation, type Room, readState, type Session, type State, StateDoc } from "./state.ts";

const context = BACKGROUND_CONTEXT;

/** Conversations with a run under way: live work that isn't a background reporter or transfer. */
export function working(graph: TaskGraph): Set<ConversationId> {
  return new Set(Object.values(graph.tasks).flatMap((task) => (task.background ? [] : [task.conversationId])));
}

/**
 * The Board as its observers see it now: each room with its activity, sandbox, Git work under way and cost, and each
 * manager and session with what it's doing, its model, context and cost. Derived on demand from the state, the task
 * graph, Pi's agent, live and usage documents and the sandboxes; nothing here is stored.
 */
export class Overview {
  private readonly reconfigurations = new Set<() => void>();

  constructor(
    private readonly harness: Harness,
    private readonly models: Models,
    private readonly sandboxes: Sandboxes,
    private readonly config: () => Config,
    private readonly pages: Pages,
  ) {}

  async board(graph?: TaskGraph): Promise<BoardView> {
    const { name, cwd, statuses, workers } = this.config();
    const state = await readState(this.harness);
    graph ??= await taskGraph(this.harness);
    const operations = await this.operations(graph);
    const rooms = await Promise.all(state.rooms.map((room) => this.roomView(state, room, graph, operations)));
    return {
      name,
      cwd,
      statuses,
      workers: workers.map((worker) => worker.name),
      rooms,
      tasks: state.tasks,
      pages: await this.pages.list(),
    };
  }

  async room(room: Room): Promise<RoomView> {
    const graph = await taskGraph(this.harness);
    return this.roomView(await readState(this.harness), room, graph, await this.operations(graph));
  }

  /** The room's manager, then its sessions by number. */
  async sessions(room: Room): Promise<SessionView[]> {
    return this.sessionViews(await readState(this.harness), room, await taskGraph(this.harness));
  }

  /**
   * The Board now, then after every change of its state, its live tasks (runs, tools, transfers: their commits also
   * record usage), its sandboxes, or its configuration.
   */
  async *watch(signal: AbortSignal): AsyncGenerator<BoardView> {
    const state = await this.harness.watchDoc(StateDoc, context);
    if (!state) throw new Error("The Board has no state.");
    const pages = await this.harness.watchDoc(PagesDoc, context).catch(async (error) => {
      await state.stop();
      throw error;
    });
    if (!pages) {
      await state.stop();
      throw new Error("The Board has no pages document.");
    }
    const graph = await this.harness.watchTaskGraph(context).catch(async (error) => {
      await pages.stop();
      await state.stop();
      throw error;
    });
    const reconfigured = (changed: () => void) => {
      this.reconfigurations.add(changed);
      return () => this.reconfigurations.delete(changed);
    };
    yield* observe(
      [state, pages, graph, (changed) => this.sandboxes.onChange(changed), reconfigured],
      () => this.board(graph.value),
      signal,
    );
  }

  /** Tells the watches that `board.yaml` changed: workers, statuses and models show from the next overview. */
  reconfigured(): void {
    for (const changed of this.reconfigurations) changed();
  }

  private async roomView(
    state: Readonly<State>,
    room: Room,
    graph: TaskGraph,
    operations: Map<number, string[]>,
  ): Promise<RoomView> {
    const sessions = await this.sessionViews(state, room, graph);
    const costs = sessions.map((session) => session.cost);
    const removeAt = this.sandboxes.removeAt(room);
    return {
      id: room.id,
      title: room.title,
      createdAt: room.createdAt,
      activeAt: room.activeAt,
      ...(room.closedAt !== undefined && { closedAt: room.closedAt }),
      waiting: room.waiting === true,
      working: sessions.some((session) => session.working),
      branch: room.branch,
      ...this.sandboxes.state(room.id),
      ...(removeAt !== undefined && { removeAt }),
      operations: operations.get(room.id) ?? [],
      sessions,
      ...(costs.every((cost) => cost !== undefined) && { cost: costs.reduce((total, cost) => total + (cost ?? 0), 0) }),
    };
  }

  private async sessionViews(state: Readonly<State>, room: Room, graph: TaskGraph): Promise<SessionView[]> {
    const busy = working(graph);
    const people: { key: SessionKey; worker: string; conversation: ConversationId; session?: Session }[] = [
      { key: "manager", worker: "manager", conversation: room.conversation },
      ...state.sessions
        .filter((s) => s.room === room.id)
        .map((s) => ({ key: s.number, worker: s.worker, conversation: s.conversation, session: s })),
    ];
    return Promise.all(
      people.map(async ({ key, worker, conversation, session }) => {
        const [agentDoc, usage] = await Promise.all([
          this.harness.snapshot(AgentDoc, conversation, context),
          this.harness.snapshot(UsageDoc, conversation, context),
        ]);
        const model = agentDoc?.model && this.models.getModel(agentDoc.model.provider, agentDoc.model.modelId);
        const now = busy.has(conversation);
        return {
          key,
          worker,
          working: now,
          ...(now && { doing: await this.doing(conversation) }),
          ...(session?.brief && { brief: session.brief }),
          ...(agentDoc?.model && { model: `${agentDoc.model.provider}/${agentDoc.model.modelId}` }),
          ...(agentDoc?.thinkingLevel && { thinking: agentDoc.thinkingLevel }),
          ...(room.closedAt === undefined && { context: await this.contextUse(conversation, model?.contextWindow) }),
          cost: costOf(usage),
        } satisfies SessionView;
      }),
    );
  }

  /** The Git transfers and cleanup under way in each room, from the task graph: `pull main`, `close`. */
  private async operations(graph: TaskGraph): Promise<Map<number, string[]>> {
    const operations = new Map<number, string[]>();
    for (const node of Object.values(graph.tasks)) {
      if (node.kind !== OPERATION) continue;
      const task = await this.harness.getTask(node.id, context);
      // Every task of this kind was created with an `Operation` as its input.
      const operation = task?.input as Operation | undefined;
      if (operation)
        operations.set(operation.room, [...(operations.get(operation.room) ?? []), operationLabel(operation)]);
    }
    return operations;
  }

  /** What a busy conversation is doing now: the tool call it runs, from its newest answer, or `thinking…`. */
  private async doing(conversation: ConversationId): Promise<string> {
    const live = await this.harness.snapshot(LiveDoc, conversation, context);
    const running = live?.tools?.find((slot) => slot.status !== "done");
    if (!running) return "thinking…";
    // Its call is in the answer before the round's results.
    const { items } = await (await openConversation(this.harness, conversation)).entries({}, 20, undefined, context);
    return items.flatMap(toolCalls).find((call) => call.id === running.callId)?.line ?? running.name;
  }

  /**
   * Share of the context window the conversation's latest request used, from that answer's reported usage; unknown
   * before any request, and after a compaction until the next answer reports it.
   */
  private async contextUse(conversation: ConversationId, window: number | undefined): Promise<number | undefined> {
    if (!window) return undefined;
    const { items } = await (await openConversation(this.harness, conversation)).entries({}, 30, undefined, context);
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

/** Dollars a conversation spent; unknown before it ran, or when a model it used has no prices. */
function costOf(usage: { models: Record<string, { totalTokens: number; cost: { total: number } }> } | undefined) {
  const models = Object.values(usage?.models ?? {});
  if (!models.length || models.some((m) => m.totalTokens > 0 && m.cost.total === 0)) return undefined;
  return models.reduce((sum, m) => sum + m.cost.total, 0);
}
