import type { Context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  configure,
  defineDoc,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Board as BoardState, Session, Task } from "../contract/index.ts";
import { changes } from "./changes.ts";
import type { Config } from "./config.ts";

/** An error the caller made, as opposed to a bug: its message is shown as is. */
export class BoardError extends Error {}

/** Everything the board keeps, in one Pi Durable document. */
type State = {
  tasks: Task[];
  sessions: Session[];
  /** Instances started per worker, so session numbers are never reused. */
  started: Record<string, number>;
  /** The last task number used. */
  lastTask: number;
};

const StateDoc = defineDoc<State>({
  kind: "board.state",
  version: 1,
  scope: "session",
  initial: () => ({ tasks: [], sessions: [], started: {}, lastTask: 0 }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

/** The board's operations, over one open Harness. */
export class Board {
  private constructor(
    private readonly harness: Harness,
    private readonly config: Config,
    private readonly context: Context,
  ) {}

  /** Opens the board, creating its state on first use. */
  static async open(harness: Harness, config: Config, context: Context): Promise<Board> {
    await harness.commit((tx) => tx.doc(StateDoc), context);
    return new Board(harness, config, context);
  }

  /** The board now, then again after every change. A session is busy while its conversation has live tasks. */
  async *watch(signal?: AbortSignal): AsyncGenerator<BoardState> {
    const state = await this.harness.watchDoc(StateDoc, this.context);
    if (!state) return;
    const graph = await this.harness.watchTaskGraph(this.context);
    const { name, statuses, workers } = this.config;

    for await (const _ of changes([state, graph], signal)) {
      const { tasks, sessions } = state.value;
      const working = new Set(Object.values(graph.value.tasks).map((task) => task.conversationId as number));
      const busy = sessions.filter((session) => working.has(session.conversation)).map((session) => session.id);
      yield { name, statuses, workers, tasks, sessions, busy };
    }
  }

  async createTask(title: string, description: string): Promise<Task> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      const status = this.config.statuses[0]?.name ?? "backlog";
      const task = {
        id: `${this.config.taskPrefix}-${++state.lastTask}`,
        title,
        description,
        status,
        createdAt: now,
        updatedAt: now,
      };
      state.tasks.push(task);
      return task;
    }, this.context);
  }

  async moveTask(id: string, status: string): Promise<Task> {
    if (!this.config.statuses.some((known) => known.name === status)) throw new BoardError(`No status "${status}".`);
    return this.updateTask(id, { status });
  }

  /**
   * Assign to a session, or to a worker, which starts a new session; one commit does both. Then the task goes to the
   * session as input: it starts a run, or steers the one under way.
   */
  async assignTask(id: string, to: string): Promise<Task> {
    const { task, session } = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = state.tasks.find((task) => task.id === id);
      if (!task) throw new BoardError(`No task "${id}".`);
      const session = state.sessions.find((session) => session.id === to) ?? (await this.startSession(tx, state, to));
      Object.assign(task, { assignee: session.id, updatedAt: Date.now() });
      // Drafts are revoked when the commit ends: return copies.
      return { task: { ...task }, session: { ...session } };
    }, this.context);

    const conversation = await this.harness.conversation(session.conversation as ConversationId, this.context);
    await conversation?.submit({ type: "input", content: prompt(task), whenBusy: "steer" }, this.context);
    return task;
  }

  /** A session's conversation. */
  async conversation(sessionId: string): Promise<Conversation> {
    const state = await this.harness.snapshot(StateDoc, this.context);
    const session = state?.sessions.find((session) => session.id === sessionId);
    if (!session) throw new BoardError(`No session "${sessionId}".`);
    const conversation = await this.harness.conversation(session.conversation as ConversationId, this.context);
    if (!conversation) throw new Error(`Session "${sessionId}" has no conversation.`);
    return conversation;
  }

  /** Creates a conversation for a new session of `workerName`, inside the caller's commit. */
  private async startSession(tx: Tx, state: State, workerName: string): Promise<Session> {
    const worker = this.config.workers.find((worker) => worker.name === workerName);
    if (!worker) throw new BoardError(`No session or worker "${workerName}".`);
    const [provider = "", ...model] = worker.model.split("/");

    const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await configure(tx, conversation.id, {
      model: { provider, modelId: model.join("/") },
      thinkingLevel: worker.thinking,
      instructions: worker.instructions,
      cwd: this.config.cwd,
    });
    const number = (state.started[worker.name] ?? 0) + 1;
    state.started[worker.name] = number;
    const session = {
      id: `${worker.name}-${number}`,
      worker: worker.name,
      conversation: conversation.id,
      startedAt: Date.now(),
    };
    state.sessions.push(session);
    return session;
  }

  private async updateTask(id: string, change: Partial<Task>): Promise<Task> {
    return this.harness.commit(async (tx) => {
      const task = (await tx.doc(StateDoc)).tasks.find((task) => task.id === id);
      if (!task) throw new BoardError(`No task "${id}".`);
      Object.assign(task, change, { updatedAt: Date.now() });
      return { ...task };
    }, this.context);
  }
}

function prompt(task: Task): string {
  return [`You are assigned task ${task.id}: ${task.title}`, task.description].filter(Boolean).join("\n\n");
}
