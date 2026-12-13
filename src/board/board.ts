import { mkdir, realpath } from "node:fs/promises";
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ImageContent, Models } from "@earendil-works/pi-ai";
import {
  AgentDoc,
  AssistantEntry,
  CompactionEntry,
  type Conversation,
  ConversationBusy,
  type ConversationId,
  type ConversationOwnership,
  type ConversationView,
  configure,
  createRegistry,
  type Extension,
  Harness,
  LiveDoc,
  type Registry,
  type TaskGraph,
  type TaskId,
  type Tx,
  UsageDoc,
} from "@earendil-works/pi-durable";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools, type ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { McpClient } from "@earendil-works/pi-mcp";
import type { Config } from "../config.ts";
import { Auth } from "../integrations/auth.ts";
import { connectMcp } from "../integrations/mcp.ts";
import { loadModels, modelProblems, splitModel } from "../integrations/models.ts";
import type { BoardPaths } from "../paths.ts";
import {
  imagesOf,
  inputContent,
  type Message,
  MessageEntry,
  messageOf,
  notice,
  sharedImages,
  toolCalls,
} from "../transcript.ts";
import type { Agent, Overview, RoomView, SessionKey, SessionView, Task } from "../types.ts";
import { boardExtension } from "./agents/board.ts";
import { MANAGER, managerExtension } from "./agents/manager.ts";
import { mcpExtension, mcpExtensionName } from "./agents/mcp.ts";
import { SKILLS, skillsExtension } from "./agents/skills.ts";
import { Changes } from "./changes.ts";
import { fitImages, labelled, newRequestId, parseRef } from "./images.ts";
import { Pages } from "./pages.ts";
import { Anchor, Reporter } from "./reporter.ts";
import { git } from "./sandbox/git.ts";
import { Sandboxes } from "./sandbox/sandboxes.ts";
import { SandboxTask, type SandboxWork } from "./sandbox/task.ts";
import { BoardError, copy, type Room, type Session, type State, StateDoc, sessionLabel } from "./state.ts";

const context = BACKGROUND_CONTEXT;
const DAY = 24 * 60 * 60 * 1000;
/** How long `sandbox_pull` and `sandbox_push` wait for their result before answering that it's under way. */
const TRANSFER_WAIT_MS = 10_000;
/** How long `room_stop` waits for the room's work to stop before answering that it's stopping. */
const STOP_WAIT_MS = 10_000;
/** What the manager reads when the coding agent stops its room. */
const STOPPED =
  "The coding agent stopped this room's work: your run, your sessions' runs and their pending answers. Nothing failed; wait for its next message.";

/** How long `room_continue` waits to tell a conversation that has nothing to answer from one that continues. */
const CONTINUE_WAIT_MS = 1_000;

/** Board's durable task definitions, made once. */
type Work = { anchor: typeof Anchor; reporter: ReturnType<typeof Reporter>; sandbox: ReturnType<typeof SandboxTask> };

/** The manager, or a session, of a room. */
export type Who = { room: Room; session?: Session };

/**
 * One Board: its Harness, where every room's manager, every session and every page is a conversation, and the
 * operations on its rooms, sessions, tasks and pages. MCP calls these directly; the private streams watch them.
 */
export class Board {
  readonly pages = new Pages(this);
  private sweeper: ReturnType<typeof setInterval> | undefined;
  private readonly configListeners = new Set<() => void>();

  private constructor(
    private current: Config,
    readonly paths: BoardPaths,
    readonly auth: Auth,
    readonly models: Models,
    readonly harness: Harness,
    readonly sandboxes: Sandboxes,
    private readonly registry: Registry,
    readonly images: ImageProcessor,
    private clients: Clients,
    private readonly work: Work,
    /** The Board's own conversation: it owns the sandbox tasks, outside every room's abort. */
    private readonly root: ConversationId,
  ) {}

  get config(): Config {
    return this.current;
  }

  /**
   * Opens the Board of `config`. Every extension is installed before pending work resumes, and a room whose first
   * message wasn't admitted yet gets it. Throws what keeps it from running: a sign-in, an MCP server.
   */
  static async open(config: Config, paths: BoardPaths): Promise<Board> {
    const auth = new Auth(paths.auth);
    const models = loadModels(auth);
    const problems = await modelProblems(models, [config.manager, ...config.agents]);
    if (problems.length) throw new BoardError(problems.join("\n"));
    const clients = await connectAll(config, auth);

    await mkdir(paths.clones, { recursive: true });
    const sandboxes = new Sandboxes(await realpath(paths.clones), config);
    const images = await createNodePiImages();
    const registry = createRegistry();
    let board: Board | undefined;
    const get = () => board as Board;
    const coding = createCodingTools({ images });
    const fit = createFitImagesExtension(images);
    const work: Work = { anchor: Anchor, reporter: Reporter(get), sandbox: SandboxTask(get) };
    const shared = boardExtension(get, [work.anchor, work.reporter, work.sandbox]);
    registry.install(coding);
    registry.install(fit);
    registry.install(shared);
    registry.install(managerExtension(get));
    registry.install(skillsExtension(get));
    for (const { extension } of clients.values()) registry.install(extension);

    const harness = await Harness.open(
      await openNodeSqliteStorage(paths.database),
      {
        models,
        registry,
        // Managers, skills and MCP servers are per conversation: `createConversation` adds them.
        settings: () => ({ extensions: [coding, fit, shared] }),
        env: async ({ conversationId }) => {
          const who = await board?.whoIs(conversationId);
          return who && sandboxes.env(who.room);
        },
        onReport: (report) => console.error(`[${report.kind}]`, report.error),
      },
      context,
    );
    const root = (await harness.root(context)).id;
    board = new Board(config, paths, auth, models, harness, sandboxes, registry, images, clients, work, root);
    await harness.commit((tx) => tx.doc(StateDoc), context);
    for (const room of (await board.state()).rooms) if (room.first) await board.admitFirst(room.id);
    harness.resume();

    // Every room's sandbox is known before the Board is ready; giving back unused ones can take longer.
    const { rooms } = await board.state();
    await Promise.all(rooms.map((room) => sandboxes.refresh(room)));
    const sweep = async () => sandboxes.sweep((await board?.state())?.rooms ?? []);
    board.sweeper = setInterval(sweep, DAY);
    void sweep();
    return board;
  }

  /** Stops scheduling and closes storage: pending work stays pending until the Board opens again. */
  async close(): Promise<void> {
    clearInterval(this.sweeper);
    await this.harness.close(context);
    await Promise.allSettled([...this.clients.values()].map(({ client }) => client.close()));
  }

  /**
   * Applies a changed `board.yaml`, or throws why it can't and keeps the old one. The new MCP servers connect first
   * and the providers must be signed in, so a failure changes nothing. Returns what changed.
   */
  async reload(config: Config): Promise<string[]> {
    const old = this.current;
    if (config.name !== old.name) throw new BoardError(`The name changed to "${config.name}": that's another Board.`);
    if (config.cwd !== old.cwd) throw new BoardError("cwd changed: board restart applies it.");
    const problems = await modelProblems(this.models, [config.manager, ...config.agents]);
    if (problems.length) throw new BoardError(problems.join("\n"));
    const kept: Clients = new Map(
      [...this.clients].filter(([name, { url }]) => config.mcp.some((s) => s.name === name && s.url === url)),
    );
    const added = await connectAll(
      { ...config, mcp: config.mcp.filter((server) => !kept.has(server.name)) },
      this.auth,
    );
    // Installing an extension by an installed name replaces it; one whose server went is uninstalled.
    for (const [name, { client, extension }] of this.clients) {
      if (kept.has(name)) continue;
      if (!added.has(name)) this.registry.uninstall(extension);
      void client.close();
    }
    for (const { extension } of added.values()) this.registry.install(extension);
    this.clients = new Map([...kept, ...added]);
    this.current = config;
    this.sandboxes.config = config;
    for (const listener of this.configListeners) listener();
    return describeChanges(old, config);
  }

  async state(): Promise<Readonly<State>> {
    const state = await this.harness.snapshot(StateDoc, context);
    if (!state) throw new Error("The Board has no state.");
    return state;
  }

  /** The room and session `conversation` belongs to, by its id. */
  async whoIs(conversation: ConversationId): Promise<Who | undefined> {
    const { rooms, sessions } = await this.state();
    const session = sessions.find((session) => session.conversation === conversation);
    const room = rooms.find((room) => (session ? room.id === session.room : room.conversation === conversation));
    return room && { room, session };
  }

  /** The agent a session runs, or the manager. */
  agentOf(session?: Session): Agent | undefined {
    return session ? this.config.agents.find((agent) => agent.name === session.agent) : this.config.manager;
  }

  async room(id: number): Promise<Room> {
    const room = (await this.state()).rooms.find((room) => room.id === id);
    if (!room) throw new BoardError(`No room #${id}.`);
    return room;
  }

  /** A room's session by its number; `manager` is the room's manager. */
  async who(id: number, key: SessionKey): Promise<Who> {
    const room = await this.room(id);
    if (key === "manager") return { room };
    const session = (await this.state()).sessions.find((s) => s.room === id && s.number === key);
    if (!session) throw new BoardError(`#${id} has no session #${key}. room_sessions lists them.`);
    return { room, session };
  }

  // ── rooms ────────────────────────────────────────────────────────────────────

  /**
   * Opens a room with its manager, whose first input is `text`, from the coding agent. The room and the manager's
   * conversation are one commit, the message's admission the next: a room is never left without its first message,
   * since `open` admits one that was left.
   */
  async createRoom(text: string, images: ImageContent[], title?: string): Promise<{ room: Room; notes: string[] }> {
    const { cwd, manager } = this.config;
    const base = (
      await git(cwd, "rev-parse", "HEAD").catch(() => {
        throw new BoardError(`The repo at ${cwd} has no commits yet: a room's branch starts from one.`);
      })
    ).trim();
    const requestId = newRequestId();
    const fitted = await this.fit(images, manager);
    const content = inputContent("coding agent", text, labelled(requestId, fitted.images));
    const now = Date.now();
    const room = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const conversation = await this.createConversation(tx, manager, [MANAGER]);
      state.rooms.push({
        id: ++state.last.room,
        title: title ?? (text.split("\n")[0]?.trim().slice(0, 80) || "Untitled"),
        conversation,
        base,
        createdAt: now,
        activeAt: now,
        first: { requestId, content },
      });
      return copy(state.rooms.at(-1) as Room);
    }, context);
    crashPoint("room-created");
    await this.admitFirst(room.id);
    return { room, notes: fitted.notes };
  }

  /** Admits a room's first message, once: the admission and forgetting it are one commit. */
  private async admitFirst(id: number): Promise<void> {
    const conversation = await this.conversation((await this.room(id)).conversation);
    await this.harness.commit(async (tx) => {
      const room = (await tx.doc(StateDoc)).rooms.find((room) => room.id === id);
      if (!room?.first) return;
      const { requestId, content } = copy(room.first);
      await conversation.admit(tx, {
        type: "input",
        content,
        requestId,
        entry: { kind: MessageEntry.kind, data: { from: "coding agent", at: Date.now() } },
        whenBusy: "steer",
      });
      delete room.first;
    }, context);
  }

  /**
   * Gives the coding agent's message to the room's manager: it steers the run under way, or, with `followUp`, waits
   * for its answer; an idle manager starts a run. A closed room opens again with it, in the same commit.
   */
  async sendRoom(id: number, text: string, images: ImageContent[], followUp = false) {
    const room = await this.room(id);
    const requestId = newRequestId();
    const fitted = await this.fit(images, this.config.manager);
    const reopened = room.closedAt !== undefined;
    const note = reopened ? `${reopenNote(room)}\n\n` : "";
    const content = inputContent("coding agent", note + text, labelled(requestId, fitted.images));
    const conversation = await this.conversation(room.conversation);
    const working = (await this.working()).has(room.conversation);
    await this.harness.commit(async (tx) => {
      await conversation.admit(tx, {
        type: "input",
        content,
        requestId,
        entry: { kind: MessageEntry.kind, data: { from: "coding agent", at: Date.now() } },
        whenBusy: followUp ? "followUp" : "steer",
      });
      const found = (await tx.doc(StateDoc)).rooms.find((known) => known.id === id);
      if (!found) return;
      delete found.closedAt;
      delete found.waiting;
      found.activeAt = Date.now();
    }, context);
    return { reopened, working, notes: fitted.notes };
  }

  /** Returns a closed room to the open list, without a message, a run or a sandbox. False when it's open. */
  async reopenRoom(id: number): Promise<boolean> {
    const room = await this.room(id);
    if (room.closedAt === undefined) return false;
    const conversation = await this.conversation(room.conversation);
    await this.harness.commit(async (tx) => {
      // The manager reads it with the next message.
      await conversation.admit(tx, notice(reopenNote(room)));
      const found = (await tx.doc(StateDoc)).rooms.find((known) => known.id === id);
      if (found) delete found.closedAt;
    }, context);
    return true;
  }

  /** Marks the room as waiting for the coding agent's decision, until its next message. */
  async requestInput(id: number): Promise<void> {
    await this.harness.commit(async (tx) => {
      const room = (await tx.doc(StateDoc)).rooms.find((room) => room.id === id);
      if (room) room.waiting = true;
    }, context);
  }

  async renameRoom(id: number, title: string): Promise<void> {
    await this.room(id);
    await this.harness.commit(async (tx) => {
      const room = (await tx.doc(StateDoc)).rooms.find((room) => room.id === id);
      if (room) room.title = title;
    }, context);
  }

  /**
   * Closes a room: it leaves the open lists at once, and a durable task stops its manager and sessions, saves its work
   * on its branch and removes its sandbox, then says how that went in the room's history. False when it's closed.
   */
  async closeRoom(id: number): Promise<boolean> {
    const room = await this.room(id);
    if (room.closedAt !== undefined) return false;
    await this.harness.commit(async (tx) => {
      const found = (await tx.doc(StateDoc)).rooms.find((known) => known.id === id);
      if (!found) return;
      found.closedAt = Date.now();
      delete found.waiting;
      await this.startWork(tx, found, { op: "close" });
    }, context);
    return true;
  }

  /**
   * Starts a Git transfer in a durable task, and waits a little for it: its result when it finishes in time, else
   * undefined, and the room's history gets the result.
   */
  async transfer(id: number, op: "pull" | "push", branch: string): Promise<string | undefined> {
    const room = await this.room(id);
    if (op === "pull" && room.closedAt !== undefined)
      throw new BoardError(`#${id} is closed. room_reopen it first: a pull merges into its sandbox.`);
    const task = await this.harness.commit((tx) => this.startWork(tx, room, { op, branch }), context);
    const wait = withAbortSignal(AbortSignal.timeout(TRANSFER_WAIT_MS), context);
    const settled = await this.harness.waitForTask(task, wait).catch(() => undefined);
    const outcome = settled?.state.outcome;
    return outcome?.status === "completed" ? (outcome.result as string) : undefined;
  }

  /**
   * Stops the room's work: its manager's run, its sessions' runs and the reporters between them, in one native abort
   * of the manager's ownership tree, which holds them all. The room stays open, with its history, branch and sandbox;
   * the next message starts fresh work. The abort is committed before it's awaited, so a restart finishes it; this
   * waits a little and says whether it's done. Undefined when nothing ran.
   */
  async stopRoom(id: number): Promise<"stopped" | "stopping" | undefined> {
    const room = await this.room(id);
    if (room.closedAt !== undefined) throw new BoardError(`#${id} is closed: nothing runs in it.`);
    const { sessions } = await this.state();
    const inRoom = new Set([room.conversation, ...sessions.filter((s) => s.room === id).map((s) => s.conversation)]);
    const tasks = Object.values((await this.graph()).tasks);
    const running = tasks.some((task) => task.conversationId !== undefined && inRoom.has(task.conversationId));
    if (!running) return undefined;
    // In the manager's history first, so it knows why its tools and sessions ended.
    const manager = await this.conversation(room.conversation);
    await this.harness.commit((tx) => manager.admit(tx, notice(STOPPED)), context);
    const done = this.cancel(room);
    const wait = withAbortSignal(AbortSignal.timeout(STOP_WAIT_MS), context);
    return awaitWithContext(done, wait).then(
      () => "stopped" as const,
      () => "stopping" as const,
    );
  }

  /**
   * Cancels a room's work: the native abort of its manager's ownership tree, background work included: its run, its
   * reporters, and its sessions through their anchors. Sandbox tasks belong to the Board's own conversation, so this
   * never reaches a close's cleanup or a transfer, nor the caller.
   */
  async cancel(room: Room): Promise<void> {
    await (await this.conversation(room.conversation)).abort(context, { background: true });
  }

  /**
   * Continues the manager's conversation as it is, without a new message: Pi's native continue, for a run that ended
   * without an answer (an error, a stop, a restart). Returns once it's admitted; when the conversation has nothing to
   * answer, that's settled at once and said.
   */
  async continueRoom(id: number): Promise<"continuing" | "answered"> {
    const room = await this.room(id);
    if (room.closedAt !== undefined) throw new BoardError(`#${id} is closed. room_reopen it first.`);
    const manager = await this.conversation(room.conversation);
    const submission = await manager.submit({ type: "continue" }, context).catch((error) => {
      if (error instanceof ConversationBusy) throw new BoardError(`#${id}'s manager is working: nothing to continue.`);
      throw error;
    });
    const settled = await submission
      .wait(withAbortSignal(AbortSignal.timeout(CONTINUE_WAIT_MS), context))
      .catch(() => undefined);
    return settled?.status === "unanswered" && settled.reason === "nothing_to_answer" ? "answered" : "continuing";
  }

  private startWork(tx: Tx, room: Room, work: SandboxWork): Promise<TaskId> {
    return tx.createTask(
      this.work.sandbox,
      { room: room.id, ...work },
      { ownership: { kind: "conversation" }, conversationId: this.root, background: true },
    );
  }

  /**
   * One page of a conversation's history: page 1 the newest `limit` items, page 2 the ones before them, each page
   * oldest first, and whether older items remain. `pick` makes an entry an item, or skips it; it sees entries newest
   * first. Reads through Pi Durable's own cursors and stops once the page and what's older are known.
   */
  async history<T>(
    conversationId: ConversationId,
    page: number,
    limit: number,
    pick: (entry: Entry) => T | undefined,
  ): Promise<{ items: T[]; older: boolean }> {
    const conversation = await this.conversation(conversationId);
    const skip = (page - 1) * limit;
    const items: T[] = [];
    let cursor: Parameters<Conversation["entries"]>[2];
    do {
      const found = await conversation.entries({}, 100, cursor, context);
      for (const entry of found.items) {
        const item = pick(entry);
        if (item === undefined) continue;
        if (items.length === skip + limit) return { items: items.slice(skip).reverse(), older: true };
        items.push(item);
      }
      cursor = found.next;
    } while (cursor);
    return { items: items.slice(skip).reverse(), older: false };
  }

  /**
   * The room's exchange with the coding agent: its messages, the manager's answers and the Board's notes, each with
   * its images. Sessions' reports to the manager aren't part of it.
   */
  roomMessages(room: Room, page: number, limit: number) {
    return this.history(
      room.conversation,
      page,
      limit,
      said("manager", (message) => !message.from.startsWith("#")),
    );
  }

  /**
   * The latest final answer of a manager or session, with its images; `newer` when a message came after it, so it
   * answers an earlier one; `failed` when the latest run ended in an error instead. Never a partial output.
   */
  async latestAnswer(who: Who): Promise<{ answer?: Said; newer: boolean; failed?: string }> {
    const answerer = who.session ? sessionLabel(who.session) : "manager";
    let newer = false;
    let failed: string | undefined;
    const pick = said(answerer, () => true);
    let answer: Said | undefined;
    // The scan goes on to the answer's predecessor, so every image its run shared is attached.
    await this.history(who.session?.conversation ?? who.room.conversation, 1, 1, (entry) => {
      const item = pick(entry);
      if (!item) return undefined;
      if (answer) return item;
      if (item.from !== answerer) newer = true;
      else if (!item.final) failed ??= item.text;
      else answer = item;
      return answer;
    });
    return { answer, newer, ...(failed !== undefined && { failed }) };
  }

  // ── sessions ─────────────────────────────────────────────────────────────────

  /**
   * Starts a session of `agent` in the room and gives it the manager's first message; the session's answer comes back
   * to the manager. The session and its reporter are one commit.
   */
  async createSession(room: Room, agent: string, text: string, images: string[]): Promise<Session> {
    const definition = this.config.agents.find((known) => known.name === agent);
    if (!definition)
      throw new BoardError(
        `No agent "${agent}". Agents: ${this.config.agents.map((a) => a.name).join(", ") || "none"}.`,
      );
    await this.resolveImages(room, images);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const number = Math.max(0, ...state.sessions.filter((s) => s.room === room.id).map((s) => s.number)) + 1;
      // Owned by an anchor, a background task of the manager's conversation, as Pi's background subagents are: the
      // manager's own runs never wait for it, and stopping the room reaches it.
      const anchor = await tx.createTask(this.work.anchor, null, {
        ownership: { kind: "conversation" },
        conversationId: room.conversation,
        background: true,
      });
      const conversation = await this.createConversation(tx, definition, [], { kind: "task", taskId: anchor });
      const session: Session = { room: room.id, number, agent, conversation, startedAt: Date.now() };
      state.sessions.push(session);
      await this.report(tx, state, room, session, text, images, false);
      return copy(session);
    }, context);
  }

  /**
   * Sends the manager's message to a session: it steers the session's run, or follows it with `followUp`, or starts
   * one. A durable reporter delivers it and brings the answer back to the manager, once.
   */
  async messageSession(session: Session, text: string, images: string[], followUp: boolean): Promise<void> {
    const room = await this.room(session.room);
    await this.resolveImages(room, images);
    await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      await this.report(tx, state, room, session, text, images, followUp);
    }, context);
  }

  /** A reporter for the manager's message: a background task of the manager's conversation, as in Pi's example. */
  private async report(
    tx: Tx,
    state: State,
    room: Room,
    session: Session,
    text: string,
    images: string[],
    followUp: boolean,
  ) {
    const found = state.sessions.find((s) => s.room === session.room && s.number === session.number);
    if (found) found.brief = { text: text.trim().split("\n")[0] ?? "", at: Date.now() };
    const current = state.rooms.find((known) => known.id === room.id);
    if (current) current.activeAt = Date.now();
    await tx.createTask(
      this.work.reporter,
      { room: session.room, session: session.number, text, images, followUp },
      { ownership: { kind: "conversation" }, conversationId: room.conversation, background: true },
    );
  }

  /** What the overview and `room_sessions` show of a room's manager and sessions. */
  async sessionViews(room: Room, graph?: TaskGraph): Promise<SessionView[]> {
    const working = await this.working(graph);
    const { sessions } = await this.state();
    const people: { key: SessionKey; agent: string; conversation: ConversationId; session?: Session }[] = [
      { key: "manager", agent: "manager", conversation: room.conversation },
      ...sessions
        .filter((s) => s.room === room.id)
        .map((s) => ({ key: s.number, agent: s.agent, conversation: s.conversation, session: s })),
    ];
    return Promise.all(
      people.map(async ({ key, agent, conversation, session }) => {
        const [agentDoc, usage] = await Promise.all([
          this.harness.snapshot(AgentDoc, conversation, context),
          this.harness.snapshot(UsageDoc, conversation, context),
        ]);
        const busy = working.has(conversation);
        const model = agentDoc?.model && this.models.getModel(agentDoc.model.provider, agentDoc.model.modelId);
        return {
          key,
          agent,
          working: busy,
          ...(busy && { doing: await this.doing(conversation) }),
          ...(session?.brief && { brief: session.brief }),
          ...(agentDoc?.model && { model: `${agentDoc.model.provider}/${agentDoc.model.modelId}` }),
          ...(agentDoc?.thinkingLevel && { thinking: agentDoc.thinkingLevel }),
          ...(room.closedAt === undefined && { context: await this.contextUse(conversation, model?.contextWindow) }),
          cost: costOf(usage),
        } satisfies SessionView;
      }),
    );
  }

  /** Conversations with a run under way: live work that isn't a background reporter or transfer. */
  async working(graph?: TaskGraph): Promise<Set<ConversationId>> {
    graph ??= await this.graph();
    return new Set(
      Object.values(graph.tasks).flatMap((task) =>
        task.background || task.conversationId === undefined ? [] : [task.conversationId],
      ),
    );
  }

  /** The Git transfers and cleanup under way in each room, from the task graph: `pull main`, `close`. */
  async operations(graph: TaskGraph): Promise<Map<number, string[]>> {
    const operations = new Map<number, string[]>();
    for (const node of Object.values(graph.tasks)) {
      if (node.kind !== "board.sandbox") continue;
      const input = (await this.harness.getTask(node.id, context))?.input as
        | ({ room: number } & SandboxWork)
        | undefined;
      if (!input) continue;
      const line = input.op === "close" ? "close" : `${input.op} ${input.branch}`;
      operations.set(input.room, [...(operations.get(input.room) ?? []), line]);
    }
    return operations;
  }

  /** What a busy conversation is doing now: the tool call it runs, from its newest answer, or `thinking…`. */
  private async doing(conversation: ConversationId): Promise<string> {
    const live = await this.harness.snapshot(LiveDoc, conversation, context);
    const running = live?.tools?.find((slot) => slot.status !== "done");
    if (!running) return "thinking…";
    // Its call is in the answer before the round's results.
    const { items } = await (await this.conversation(conversation)).entries({}, 20, undefined, context);
    return items.flatMap(toolCalls).find((call) => call.id === running.callId)?.line ?? running.name;
  }

  /**
   * Share of the context window the conversation's latest request used, from that answer's reported usage; unknown
   * when a compaction came after it, or before any request.
   */
  private async contextUse(conversation: ConversationId, window: number | undefined): Promise<number | undefined> {
    if (!window) return undefined;
    const { items } = await (await this.conversation(conversation)).entries({}, 30, undefined, context);
    for (const entry of items) {
      if (CompactionEntry.is(entry)) return undefined;
      const message = entry.model?.[0];
      if (!AssistantEntry.is(entry) || message?.role !== "assistant") continue;
      const { totalTokens } = message.usage;
      return totalTokens ? Math.min(1, totalTokens / window) : undefined;
    }
    return undefined;
  }

  // ── images ───────────────────────────────────────────────────────────────────

  /** `images` fitted to the agent's model. */
  fit(images: readonly ImageContent[], agent: Agent | undefined) {
    const model = agent && this.models.getModel(...splitModel(agent.model));
    return fitImages(images, model, this.images);
  }

  /**
   * The images `refs` name, found in the room's conversations: its manager's and its sessions'. A reference to
   * anything else, another room's included, is refused.
   */
  async resolveImages(room: Room, refs: readonly string[]): Promise<ImageContent[]> {
    if (!refs.length) return [];
    const conversations = [
      room.conversation,
      ...(await this.state()).sessions.filter((s) => s.room === room.id).map((s) => s.conversation),
    ];
    const found: ImageContent[] = [];
    for (const ref of refs) {
      const parsed = parseRef(ref);
      if (!parsed) throw new BoardError(`"${ref}" isn't an image reference: they look like m-1a2b3c4d#1.`);
      const image = await this.harness.commit(async (tx) => {
        for (const conversation of conversations) {
          const record = await tx.submissionByRequest(conversation, parsed.requestId);
          const entry = record?.entry && (await tx.entry(record.entry));
          if (entry) return imagesOf(entry)[parsed.index];
        }
        return undefined;
      }, context);
      if (!image) throw new BoardError(`No image ${ref} in #${room.id}.`);
      found.push(image);
    }
    return found;
  }

  // ── tasks ────────────────────────────────────────────────────────────────────

  async tasks(status?: string): Promise<readonly Task[]> {
    if (status !== undefined) this.checkStatus(status);
    const { tasks } = await this.state();
    return status === undefined ? tasks : tasks.filter((task) => task.status === status);
  }

  async task(id: string): Promise<Task> {
    return findTask(await this.state(), id);
  }

  async createTask(title: string, description = ""): Promise<Task> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      state.tasks.push({
        id: `t-${++state.last.task}`,
        title,
        description,
        status: this.config.statuses[0]?.name ?? "todo",
        createdAt: now,
        updatedAt: now,
      });
      return copy(state.tasks.at(-1) as Task);
    }, context);
  }

  async updateTask(id: string, change: Partial<Pick<Task, "title" | "description" | "status">>): Promise<Task> {
    if (change.status !== undefined) this.checkStatus(change.status);
    return this.harness.commit(async (tx) => {
      const task = findTask(await tx.doc(StateDoc), id);
      Object.assign(task, change, { updatedAt: Date.now() });
      return copy(task);
    }, context);
  }

  async deleteTask(id: string): Promise<Task> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = copy(findTask(state, id));
      state.tasks = state.tasks.filter((known) => known.id !== task.id);
      return task;
    }, context);
  }

  private checkStatus(status: string): void {
    const names = this.config.statuses.map((s) => s.name);
    if (!names.includes(status)) throw new BoardError(`No status "${status}". Statuses: ${names.join(", ")}.`);
  }

  // ── watching ─────────────────────────────────────────────────────────────────

  /** The Board now, as the TUI's overview shows it. */
  async overview(graph?: TaskGraph): Promise<Overview> {
    const { name, cwd, manager, agents, statuses } = this.config;
    const state = await this.state();
    graph ??= await this.graph();
    const rooms = await Promise.all(state.rooms.map((room) => this.roomView(room, graph)));
    const pages = state.pages
      .filter((page) => !page.deleted)
      .map(({ path, title, name, description, version }) => ({ path, title, name, description, version }));
    return { name, cwd, statuses, agents: [manager, ...agents], rooms, tasks: state.tasks, pages };
  }

  /** A room now: its state, its sandbox and work, the Git work under way, its manager and sessions, and its cost. */
  async roomView(room: Room, graph?: TaskGraph): Promise<RoomView> {
    graph ??= await this.graph();
    const [sessions, operations] = await Promise.all([this.sessionViews(room, graph), this.operations(graph)]);
    const costs = sessions.map((session) => session.cost);
    return {
      id: room.id,
      title: room.title,
      createdAt: room.createdAt,
      activeAt: room.activeAt,
      ...(room.closedAt !== undefined && { closedAt: room.closedAt }),
      waiting: room.waiting === true,
      working: sessions.some((session) => session.working),
      branch: this.sandboxes.branch(room),
      ...this.sandboxes.state(room.id),
      operations: operations.get(room.id) ?? [],
      sessions,
      ...(costs.every((cost) => cost !== undefined) && { cost: costs.reduce((total, cost) => total + (cost ?? 0), 0) }),
    };
  }

  /**
   * The overview now, then after every change of the Board's state, its live tasks (runs, tools, transfers: their
   * commits also record usage), its sandboxes, or its configuration. Changes faster than they're read fold into one.
   */
  async *watchOverview(signal: AbortSignal): AsyncGenerator<Overview> {
    const state = await this.harness.watchDoc(StateDoc, context);
    if (!state) throw new Error("The Board has no state.");
    const graph = await this.harness.watchTaskGraph(context);
    const changed = new Changes(signal);
    for (const watch of [state, graph] as const) {
      watch.start(async () => changed.mark());
      void watch.closed.then(() => changed.end());
    }
    const stopSandboxes = this.sandboxes.onChange(() => changed.mark());
    const listener = () => changed.mark();
    this.configListeners.add(listener);
    try {
      do yield await this.overview(graph.value);
      while (await changed.next());
    } finally {
      stopSandboxes();
      this.configListeners.delete(listener);
      await Promise.all([state.stop(), graph.stop()]);
    }
  }

  /** A manager's or session's conversation view now, then after every change: Pi Durable's own, windowed. */
  async *watchConversation(who: Who, signal: AbortSignal): AsyncGenerator<ConversationView> {
    const conversation = await this.conversation(who.session?.conversation ?? who.room.conversation);
    const watch = await conversation.watch(context);
    const changed = new Changes(signal);
    watch.start(async () => changed.mark());
    void watch.closed.then(() => changed.end());
    try {
      do yield watch.value;
      while (await changed.next());
    } finally {
      await watch.stop();
    }
  }

  private async graph(): Promise<TaskGraph> {
    const watch = await this.harness.watchTaskGraph(context);
    await watch.stop();
    return watch.value;
  }

  // ── inside ───────────────────────────────────────────────────────────────────

  /** A conversation for `agent`, with its model, prompt, skills and MCP servers, and `extensions` besides. */
  private async createConversation(
    tx: Tx,
    agent: Agent,
    extensions: string[] = [],
    ownership: ConversationOwnership = { kind: "ownerless" },
  ): Promise<ConversationId> {
    const [provider, modelId] = splitModel(agent.model);
    // A task-owned conversation starts as a copy of its owner's agent: every field is set here.
    const conversation = await tx.createConversation({ ownership });
    await configure(tx, conversation.id, {
      model: { provider, modelId },
      thinkingLevel: agent.thinking,
      extensions: {
        add: [...extensions, ...(agent.skills.length ? [SKILLS] : []), ...agent.mcp.map(mcpExtensionName)].map(
          (name) => ({ name }),
        ),
      },
      // Instructions from pages are a prompt section instead, read again on every request.
      instructions: typeof agent.instructions === "string" && agent.instructions ? agent.instructions : null,
    });
    return conversation.id;
  }

  async conversation(id: ConversationId): Promise<Conversation> {
    const conversation = await this.harness.conversation(id, context);
    if (!conversation) throw new Error(`Conversation ${id} is missing.`);
    return conversation;
  }
}

function reopenNote(room: Room): string {
  const closed = room.closedAt ? new Date(room.closedAt).toISOString() : "earlier";
  return `This room was closed ${closed} and is open again. Its sessions were stopped, and its sandbox will be a fresh clone of board/room-${room.id}.`;
}

/** Dollars a conversation spent; unknown before it ran, or when a model it used has no prices. */
function costOf(usage: { models: Record<string, { totalTokens: number; cost: { total: number } }> } | undefined) {
  const models = Object.values(usage?.models ?? {});
  if (!models.length || models.some((m) => m.totalTokens > 0 && m.cost.total === 0)) return undefined;
  return models.reduce((sum, m) => sum + m.cost.total, 0);
}

function findTask(state: Pick<State, "tasks">, id: string): Task {
  const key = /^\d+$/.test(id) ? `t-${id}` : id.toLowerCase();
  const task = state.tasks.find((task) => task.id === key);
  if (!task) throw new BoardError(`No task "${id}".`);
  return task;
}

/** A message of a conversation, with its images: those it carried, or those its run shared before it answered. */
export type Said = Message & { final: boolean; content: ImageContent[] };

type Entry = Awaited<ReturnType<Conversation["entries"]>>["items"][number];

/**
 * Makes entries, newest first, into messages `keep` keeps, giving each answer the images `share_image` returned in
 * its run: those come before it, so after it here. Inputs steered into a run come between its shares and its answer.
 */
function said(answerer: string, keep: (message: Message) => boolean) {
  let answer: Said | undefined;
  return (entry: Entry): Said | undefined => {
    const shared = sharedImages(entry);
    if (shared.length && answer) {
      answer.content.unshift(...shared);
      answer.images = answer.content.length;
      return undefined;
    }
    const message = messageOf(entry, answerer);
    if (!message || !keep(message)) return undefined;
    const model = entry.model?.[0];
    const assistant = AssistantEntry.is(entry) && model?.role === "assistant";
    const item: Said = { ...message, final: assistant && model.stopReason === "stop", content: imagesOf(entry) };
    if (assistant) answer = item;
    return item;
  };
}

/** Each MCP server's client, by name, and the extension of its tools. */
type Clients = Map<string, { url: string; client: McpClient; extension: Extension }>;

/** Connects to every MCP server `config` lists; closes those connected when one fails, and throws its error. */
async function connectAll(config: Config, auth: Auth): Promise<Clients> {
  const clients: Clients = new Map();
  try {
    for (const server of config.mcp) {
      const client = await connectMcp(server, auth);
      clients.set(server.name, { url: server.url, client, extension: await mcpExtension(server.name, client) });
    }
  } catch (error) {
    await Promise.allSettled([...clients.values()].map(({ client }) => client.close()));
    throw error;
  }
  return clients;
}

/** What a reload changed, and when each change applies. */
function describeChanges(old: Config, next: Config): string[] {
  const changes: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const byName = (agents: Agent[]) => new Map(agents.map((agent) => [agent.name, agent]));
  const before = byName([old.manager, ...old.agents]);
  const after = byName([next.manager, ...next.agents]);
  for (const [name, agent] of after) {
    const was = before.get(name);
    if (!was) changes.push(`${name}: new agent, for new sessions.`);
    else {
      if (was.model !== agent.model || was.thinking !== agent.thinking)
        changes.push(
          `${name}: ${agent.model} (${agent.thinking}) for new ${name === "manager" ? "rooms" : "sessions"}.`,
        );
      const { model: _m, thinking: _t, ...rest } = agent;
      const { model: _wm, thinking: _wt, ...wasRest } = was;
      if (!same(rest, wasRest))
        changes.push(`${name}: role, instructions, skills, MCP or pages, from its next request.`);
    }
  }
  for (const name of before.keys()) if (!after.has(name)) changes.push(`${name}: removed; its sessions keep running.`);
  if (!same(old.statuses, next.statuses)) changes.push("statuses: now.");
  if (!same(old.sandbox, next.sandbox)) changes.push("sandbox: from each room's next VM.");
  if (!same(old.mcp, next.mcp)) changes.push("MCP servers: connected now.");
  return changes;
}

/**
 * Stops the process where `BOARD_CRASH` names `point`, as a crash would: for the tests of what a restart recovers.
 */
export function crashPoint(point: string): void {
  if (process.env.BOARD_CRASH === point) process.kill(process.pid, "SIGKILL");
}
