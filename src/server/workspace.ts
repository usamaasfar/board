import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  configure,
  createRegistry,
  Harness,
  LiveDoc,
  type Submission,
  type Tx,
  UsageDoc,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { McpClient } from "@earendil-works/pi-mcp";
import type { Config } from "../config.ts";
import { connectMcp } from "../mcp.ts";
import { loadModels, modelProblems, splitModel } from "../models.ts";
import { PAGE_PATH, pageMeta } from "../pages.ts";
import { workspaceHome } from "../paths.ts";
import { MessageEntry, roomMessage, toolCalls } from "../transcript.ts";
import type { Agent, Board, Message, Page, Room, SandboxPath, Session, Task } from "../types.ts";
import { changes } from "./changes.ts";
import { BoardError } from "./errors.ts";
import { agentExtension } from "./extensions/agent.ts";
import { MANAGER, managerExtension } from "./extensions/manager.ts";
import { mcpExtension, mcpExtensionName } from "./extensions/mcp.ts";
import { SKILLS, skillsExtension } from "./extensions/skills.ts";
import { watchPath } from "./files.ts";
import { git } from "./git.ts";
import { Sandboxes } from "./sandboxes.ts";
import { copy, PageEntry, type State, StateDoc } from "./state.ts";

const context = BACKGROUND_CONTEXT;
const DAY = 24 * 60 * 60 * 1000;

/**
 * One `board.yaml`: its own Harness, where every room's manager and every session is a conversation, and the
 * operations on its rooms, tasks, sessions and pages.
 */
export class Workspace {
  private constructor(
    private readonly harness: Harness,
    readonly config: Config,
    readonly sandboxes: Sandboxes,
    private readonly clients: McpClient[],
    private readonly sweeper: ReturnType<typeof setInterval>,
  ) {}

  /** Opens the workspace of `config`. Throws what keeps it from running here: a sign-in, an MCP server. */
  static async open(config: Config): Promise<Workspace> {
    const models = loadModels();
    const problems = await modelProblems(models, [config.manager, ...config.agents]);
    if (problems.length) throw new BoardError(problems.join("\n"));
    const clients = await Promise.all(config.mcp.map(async (server) => ({ server, client: await connectMcp(server) })));

    const data = workspaceHome(config.name);
    await mkdir(data.sandboxes, { recursive: true });
    const sandboxes = new Sandboxes(await realpath(data.sandboxes), config);
    const registry = createRegistry();
    // Set before the Harness resumes, which is before any run asks for an environment.
    let workspace: Workspace | undefined;
    const harness = await Harness.open(
      await openNodeSqliteStorage(data.database),
      {
        models,
        registry,
        // Skills, MCP servers and the manager's tools are per conversation: `configure` adds them.
        settings: () => ({ extensions: [coding, agent] }),
        env: async ({ conversationId }) => {
          const found = await workspace?.whoIs(conversationId);
          return found && sandboxes.env(found.room);
        },
        onReport: (report) => console.error(`[${config.name}] [${report.kind}]`, report.error),
      },
      context,
    );
    const coding = createCodingTools();
    const agent = agentExtension(() => workspace as Workspace);
    registry.install(coding);
    registry.install(agent);
    registry.install(managerExtension(() => workspace as Workspace));
    registry.install(skillsExtension(() => workspace as Workspace));
    for (const { server, client } of clients) registry.install(await mcpExtension(server, client));

    await harness.commit((tx) => tx.doc(StateDoc), context);
    const sweeper = setInterval(async () => sandboxes.sweep((await workspace?.state())?.rooms ?? []), DAY);
    workspace = new Workspace(
      harness,
      config,
      sandboxes,
      clients.map(({ client }) => client),
      sweeper,
    );
    harness.resume();
    await workspace.forwardOpen();
    const { rooms } = await workspace.state();
    void sandboxes.sweep(rooms).then(() => Promise.all(rooms.map((room) => sandboxes.refresh(room))));
    return workspace;
  }

  async close(): Promise<void> {
    clearInterval(this.sweeper);
    await this.harness.close(context);
    await Promise.allSettled(this.clients.map((client) => client.close()));
  }

  async state(): Promise<Readonly<State>> {
    const state = await this.harness.snapshot(StateDoc, context);
    if (!state) throw new Error("The workspace has no state.");
    return state;
  }

  // ── rooms ────────────────────────────────────────────────────────────────────

  /** Opens a room with its manager, whose first input is `message`, from the user. */
  async createRoom(message: string, title = message.split("\n")[0]?.trim().slice(0, 80) || "Untitled"): Promise<Room> {
    const { cwd, manager } = this.config;
    const base = (await git(cwd, "rev-parse", "HEAD")).trim();
    const from = (await git(cwd, "branch", "--show-current")).trim() || undefined;
    const room = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const conversation = await this.createConversation(tx, manager, [MANAGER]);
      const now = Date.now();
      state.rooms.push({
        id: ++state.last.room,
        title,
        conversation,
        base,
        ...(from && { from }),
        createdAt: now,
        activeAt: now,
      });
      return copy(state.rooms.at(-1) as Room);
    }, context);
    await this.send(room, "user", message);
    return room;
  }

  /**
   * Closes a room: stops its manager and sessions, brings its work to its branch in the repo and gives back its
   * sandbox. When git won't take the work (the branch is checked out in the repo, or moved on there), the sandbox stays
   * with it, and that's the error; the room is closed either way.
   */
  async closeRoom(room: Room): Promise<boolean> {
    const { sessions } = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const found = state.rooms.find((known) => known.id === room.id);
      if (found) found.closedAt = Date.now();
      return copy(state);
    }, context);
    const conversations = [room.conversation, ...sessions.filter((s) => s.room === room.id).map((s) => s.conversation)];
    await Promise.all(conversations.map(async (id) => (await this.conversation(id)).abort(context)));
    return this.sandboxes.close(room);
  }

  async renameRoom(id: number, title: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      const room = (await tx.doc(StateDoc)).rooms.find((room) => room.id === id);
      if (!room) throw new BoardError(`No room #${id}.`);
      room.title = title;
    }, context);
  }

  async room(id: number): Promise<Room> {
    const room = (await this.state()).rooms.find((room) => room.id === id);
    if (!room) throw new BoardError(`No room #${id}.`);
    return room;
  }

  /** Gives `text` to the room's manager: it steers the run under way, or starts one. */
  async send(room: Room, from: string, text: string, requestId?: string): Promise<void> {
    // The manager didn't see its room close: the user's next message tells it, as it opens the room again.
    if (room.closedAt && from === "user")
      text = `(This room was closed ${new Date(room.closedAt).toISOString()} and is open again: its sessions were stopped, and its sandbox is a fresh clone of board/room-${room.id}.)\n\n${text}`;
    await this.deliver(room.conversation, { from, text, at: Date.now() }, requestId);
    await this.touch(room.id, from === "user");
  }

  /**
   * The room's messages, oldest first: what the user and the sessions sent its manager, and the manager's answers. Only
   * those at or after `after` and before `before` (epoch ms), and of those the newest `limit`.
   */
  async messages(room: Room, { after = 0, before = Infinity, limit = 20 } = {}): Promise<Message[]> {
    const conversation = await this.conversation(room.conversation);
    const found: Message[] = [];
    let cursor: Parameters<Conversation["entries"]>[2];
    do {
      const page = await conversation.entries({}, 200, cursor, context);
      for (const entry of page.items) {
        const message = roomMessage(entry);
        // Entries are in the order they were written, which isn't quite `at`'s: a steered message waits for its turn.
        if (!message || message.at >= before || message.at < after) continue;
        found.push(message);
        if (found.length === limit) return found.reverse();
      }
      cursor = page.next;
    } while (cursor);
    return found.reverse();
  }

  async busyConversations(): Promise<Set<number>> {
    const graph = await this.harness.watchTaskGraph(context);
    await graph.stop();
    return new Set(
      Object.values(graph.value.tasks)
        .filter((task) => !task.background)
        .map((task) => Number(task.conversationId)),
    );
  }

  async roomStatuses(rooms: readonly Room[]) {
    const [{ sessions }, busy] = await Promise.all([this.state(), this.busyConversations()]);
    return new Map(
      rooms.map((room) => [
        room.id,
        room.closedAt
          ? "closed"
          : busy.has(room.conversation)
            ? "manager working"
            : sessions.some((s) => s.room === room.id && busy.has(s.conversation))
              ? "agent working"
              : room.needsInput
                ? "needs your input"
                : "idle",
      ]),
    );
  }

  async setRoomNeedsInput(id: number, needed: boolean): Promise<void> {
    await this.harness.commit(async (tx) => {
      const room = (await tx.doc(StateDoc)).rooms.find((room) => room.id === id);
      if (room && !room.closedAt) room.needsInput = needed;
    }, context);
  }

  // ── tasks ────────────────────────────────────────────────────────────────────

  async createTask(input: { title: string; description?: string; room?: number }): Promise<Task> {
    if (input.room !== undefined) await this.room(input.room);
    const task = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      state.tasks.push({
        id: `t-${++state.last.task}`,
        title: input.title,
        description: input.description ?? "",
        status: this.config.statuses[0]?.name ?? "todo",
        ...(input.room !== undefined && { room: input.room }),
        createdAt: now,
        updatedAt: now,
      });
      return copy(state.tasks.at(-1) as Task);
    }, context);
    if (task.room !== undefined) await this.tell(task.room, `${task.id} is yours.\n\n${taskCard(task)}`);
    return task;
  }

  /** Changes a task; the rooms it leaves and joins hear of it, and its room hears what changed. */
  async updateTask(
    id: string,
    change: Partial<Pick<Task, "title" | "description" | "status">> & { room?: number | null },
    { of }: { of?: Room } = {},
  ): Promise<Task> {
    if (change.status !== undefined && !this.config.statuses.some((status) => status.name === change.status))
      throw new BoardError(
        `No status "${change.status}". Statuses: ${this.config.statuses.map((s) => s.name).join(", ")}.`,
      );
    if (typeof change.room === "number") await this.room(change.room);
    const { room, ...rest } = change;
    const { before, task } = await this.harness.commit(async (tx) => {
      const task = findTask(await tx.doc(StateDoc), id);
      if (of && task.room !== of.id) throw new BoardError(`${id} isn't #${of.id}'s.`);
      const before = copy(task);
      Object.assign(task, rest);
      if (room === null) delete task.room;
      else if (room !== undefined) task.room = room;
      task.updatedAt = Date.now();
      return { before, task: copy(task) };
    }, context);
    if (before.room !== undefined && before.room !== task.room)
      await this.tell(before.room, `${task.id} isn't yours anymore: ${task.title}.`, { wake: false });
    if (task.room === undefined) return task;
    if (before.room !== task.room) await this.tell(task.room, `${task.id} is yours.\n\n${taskCard(task)}`);
    else if (before.title !== task.title || before.description !== task.description)
      await this.tell(task.room, `${task.id} changed.\n\n${taskCard(task)}`);
    return task;
  }

  async deleteTask(id: string): Promise<Task> {
    const task = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = copy(findTask(state, id));
      state.tasks = state.tasks.filter((known) => known.id !== task.id);
      return task;
    }, context);
    if (task.room !== undefined) await this.tell(task.room, `${task.id} was deleted: ${task.title}.`, { wake: false });
    return task;
  }

  // ── sessions ─────────────────────────────────────────────────────────────────

  /** A new session of `agent` in the room. */
  async createSession(room: Room, name: string): Promise<Session> {
    const agent = this.config.agents.find((agent) => agent.name === name);
    if (!agent)
      throw new BoardError(`No agent "${name}". Agents: ${this.config.agents.map((a) => a.name).join(", ")}.`);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const number = (state.last.sessions[agent.name] ?? 0) + 1;
      state.last.sessions[agent.name] = number;
      state.sessions.push({
        id: `${agent.name}-${number}`,
        agent: agent.name,
        room: room.id,
        conversation: await this.createConversation(tx, agent),
        startedAt: Date.now(),
      });
      return copy(state.sessions.at(-1) as Session);
    }, context);
  }

  /**
   * Sends the manager's `text` to a session of its room, and keeps its first line as the session's brief; the session's
   * answer comes back to the manager as input.
   */
  async message(session: Session, text: string): Promise<void> {
    const at = Date.now();
    await this.harness.commit(async (tx) => {
      const found = (await tx.doc(StateDoc)).sessions.find((known) => known.id === session.id);
      if (found) found.brief = { text: text.trim().split("\n")[0] ?? "", at };
    }, context);
    const submission = await this.deliver(session.conversation, { from: "manager", text, at });
    this.forward(session, submission);
  }

  /** The manager or session `conversation` is, by its id. */
  async whoIs(conversation: number): Promise<{ room: Room; session?: Session } | undefined> {
    const { rooms, sessions } = await this.state();
    const session = sessions.find((session) => session.conversation === conversation);
    const room = rooms.find((room) => (session ? room.id === session.room : room.conversation === conversation));
    return room && { room, session };
  }

  /** The agent a session runs, or the manager. */
  agentOf(session?: Session): Agent | undefined {
    return session ? this.config.agents.find((agent) => agent.name === session.agent) : this.config.manager;
  }

  // ── pages ────────────────────────────────────────────────────────────────────

  async page(path: string): Promise<{ page: Page; text: string }> {
    const page = findPage(await this.state(), path);
    return { page, text: await this.pageText(page) };
  }

  /** Pages under `under` (every page when absent) where every word of `query` is in the path, title or text. */
  async searchPages(query: string, under?: string): Promise<Page[]> {
    const words = query.toLowerCase().split(/\s+/);
    const found: Page[] = [];
    for (const page of (await this.state()).pages.filter((page) => !under || page.path.startsWith(`${under}/`))) {
      const text = `${page.path}\n${page.title}\n${await this.pageText(page)}`.toLowerCase();
      if (words.every((word) => text.includes(word))) found.push(page);
    }
    return found;
  }

  /** Creates the page at `path`, or saves `text` as its new version, as `by`. */
  async writePage(by: string, path: string, text: string): Promise<Page> {
    if (!PAGE_PATH.test(path))
      throw new BoardError(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      let page = state.pages.find((known) => known.path === path);
      if (!page) {
        const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
        const now = Date.now();
        state.pages.push({
          path,
          title: path,
          conversation: conversation.id,
          createdBy: by,
          editedBy: by,
          createdAt: now,
          editedAt: now,
        });
        state.pages.sort((a, b) => a.path.localeCompare(b.path));
        // Only changes to drafts are recorded, so take the page from the draft array.
        page = state.pages.find((known) => known.path === path) as Page;
      }
      return save(tx, page, by, text);
    }, context);
  }

  /** Replaces text in a page: each `old` appears exactly once, edits don't overlap; one version, or none. */
  async editPage(by: string, path: string, edits: { old: string; new: string }[]): Promise<Page> {
    return this.harness.commit(async (tx) => {
      const page = findPage(await tx.doc(StateDoc), path);
      const text = await latestText(tx, page);
      const order = edits
        .map((edit) => {
          const count = edit.old ? text.split(edit.old).length - 1 : 0;
          if (count !== 1)
            throw new BoardError(`"${edit.old}" appears ${count} times in ${path}; it must appear once.`);
          return { ...edit, at: text.indexOf(edit.old) };
        })
        .toSorted((a, b) => a.at - b.at);
      let next = "";
      let from = 0;
      for (const edit of order) {
        if (edit.at < from) throw new BoardError(`Edits overlap at "${edit.old}".`);
        next += text.slice(from, edit.at) + edit.new;
        from = edit.at + edit.old.length;
      }
      return save(tx, page, by, next + text.slice(from));
    }, context);
  }

  async pageText(page: Page): Promise<string> {
    const versions = await (await this.conversation(page.conversation)).entries({}, 1, undefined, context);
    return versions.items.find(PageEntry.is)?.data.text ?? "";
  }

  // ── watching ─────────────────────────────────────────────────────────────────

  /** The workspace now, then again after every change. */
  async *watch(signal?: AbortSignal): AsyncGenerator<Board> {
    const state = await this.harness.watchDoc(StateDoc, context);
    if (!state) return;
    const graph = await this.harness.watchTaskGraph(context);
    const shown = this.sandboxes.shown.watch();
    const { name, cwd, manager, agents, statuses, sandbox } = this.config;
    for await (const _ of changes([state, graph, shown], signal)) {
      const { rooms, tasks, sessions, pages } = state.value;
      const working = new Set(
        Object.values(graph.value.tasks).flatMap((task) => (task.background ? [] : [task.conversationId as number])),
      );
      const busy = [
        ...rooms.filter((room) => working.has(room.conversation)).map((room) => `manager-${room.id}`),
        ...sessions.filter((session) => working.has(session.conversation)).map((session) => session.id),
      ];
      const doing = await Promise.all(
        sessions
          .filter((session) => working.has(session.conversation))
          .map(async (session) => [session.id, await this.doing(session.conversation)] as const),
      );
      yield {
        name,
        cwd,
        statuses,
        agents: [manager, ...agents],
        sandbox,
        rooms,
        tasks,
        sessions,
        sandboxes: Object.values(shown.value),
        pages,
        busy,
        doing: Object.fromEntries(doing),
        costs: Object.fromEntries(
          await Promise.all([
            ...rooms.map(async (room) => [`manager-${room.id}`, await this.cost(room.conversation)] as const),
            ...sessions.map(async (session) => [session.id, await this.cost(session.conversation)] as const),
          ]),
        ),
      };
    }
  }

  /** A folder or file in a room's sandbox now, then again after every change. */
  async watchSandbox(room: number, path: string, signal?: AbortSignal): Promise<AsyncGenerator<SandboxPath>> {
    return watchPath(this.sandboxes.path(await this.room(room)), path, signal);
  }

  /** What a busy conversation is doing now: the tool call it runs, from its newest answer, or `thinking…`. */
  private async doing(conversation: number): Promise<string> {
    const live = await this.harness.snapshot(LiveDoc, conversation as ConversationId, context);
    const running = live?.tools?.find((slot) => slot.status !== "done");
    if (!running) return "thinking…";
    // Its call is in the answer before the round's results.
    const { items } = await (await this.conversation(conversation)).entries({}, 20, undefined, context);
    return items.flatMap(toolCalls).find((call) => call.id === running.callId)?.line ?? running.name;
  }

  /**
   * One file's changes in a room's work now, then again after every change in its clone. Without a clone, its work is
   * on its branch and doesn't change.
   */
  async watchPatch(room: number, path: string, signal?: AbortSignal): Promise<AsyncGenerator<string>> {
    const found = await this.room(room);
    const sandboxes = this.sandboxes;
    const clone = sandboxes.path(found);
    return (async function* () {
      if (!existsSync(clone)) {
        yield await sandboxes.patch(found, path);
        // It won't change; the stream stays open, as an ended one reads as the server gone.
        if (signal && !signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve));
        return;
      }
      // The top folder changes with any file, the deleted one too.
      for await (const _ of watchPath(clone, "", signal)) yield await sandboxes.patch(found, path);
    })();
  }

  /** Dollars a conversation's model calls and tools have cost. */
  private async cost(conversation: number): Promise<number> {
    const usage = await this.harness.snapshot(UsageDoc, conversation as ConversationId, context);
    return [...Object.values(usage?.models ?? {}), ...Object.values(usage?.tools ?? {})].reduce(
      (sum, { cost }) => sum + cost.total,
      0,
    );
  }

  /** A room's manager or a session's conversation, by its id: `manager-3` or `engineer-1`. */
  async conversationOf(id: string): Promise<number> {
    const { rooms, sessions } = await this.state();
    const room = id.match(/^manager-(\d+)$/)?.[1];
    const conversation =
      room === undefined
        ? sessions.find((session) => session.id === id)?.conversation
        : rooms.find((known) => known.id === Number(room))?.conversation;
    if (conversation === undefined) throw new BoardError(`No session "${id}".`);
    return conversation;
  }

  /** A page's text now, then again after every edit. */
  async watchPage(path: string, signal?: AbortSignal): Promise<AsyncGenerator<string>> {
    const watch = await (await this.conversation(findPage(await this.state(), path).conversation)).watch(context);
    return (async function* () {
      for await (const _ of changes([watch], signal))
        yield watch.value.entries.filter(PageEntry.is).at(-1)?.data.text ?? "";
    })();
  }

  /** A manager's or a session's conversation now, then again after every change. */
  async watchConversation(id: number, signal?: AbortSignal) {
    const watch = await (await this.conversation(id)).watch(context);
    return (async function* () {
      for await (const _ of changes([watch], signal)) yield watch.value;
    })();
  }

  // ── inside ───────────────────────────────────────────────────────────────────

  /** A conversation for `agent`, with its model, prompt, skills and MCP servers, and `extensions` besides. */
  private async createConversation(tx: Tx, agent: Agent, extensions: string[] = []): Promise<number> {
    const [provider, modelId] = splitModel(agent.model);
    const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await configure(tx, conversation.id, {
      model: { provider, modelId },
      thinkingLevel: agent.thinking,
      extensions: {
        add: [...extensions, ...(agent.skills.length ? [SKILLS] : []), ...agent.mcp.map(mcpExtensionName)].map(
          (name) => ({ name }),
        ),
      },
      // Instructions from pages are a prompt section instead, read again on every request.
      ...(typeof agent.instructions === "string" && agent.instructions && { instructions: agent.instructions }),
    });
    return conversation.id;
  }

  /** Gives `message` to a conversation as input: it steers the run under way, or starts one. */
  private async deliver(conversation: number, message: Message, requestId?: string): Promise<Submission> {
    return (await this.conversation(conversation)).submit(
      {
        type: "input",
        content: `[${message.from}]\n${message.text}`,
        entry: { kind: MessageEntry.kind, data: { ...message } },
        whenBusy: "steer",
        // Someone else's message stays when the conversation is stopped: they can't take it back.
        onAbort: "keep",
        ...(requestId && { requestId }),
      },
      context,
    );
  }

  /**
   * Waits for a session to answer `submission`, then gives the answer to its room's manager. An input steered into a
   * run settles with that run's answer, so the answer's entry is the request id: each answer reaches the manager once.
   */
  private forward(session: Session, submission: Submission): void {
    this.answerOf(session, submission).catch((error) => console.error(`[${this.config.name}]`, error));
  }

  private async answerOf(session: Session, submission: Submission): Promise<void> {
    const settled = await submission.wait(context);
    const room = await this.room(session.room);
    // A closed room's sessions were stopped on purpose: their manager doesn't need to hear it.
    if (settled.type !== "input" || room.closedAt) return;
    if (settled.status === "unanswered") {
      const why = `(no answer: ${settled.reason}${settled.detail ? `, ${JSON.stringify(settled.detail)}` : ""})`;
      return this.send(room, session.id, why, `unanswered-${settled.id}`);
    }
    const entry = (
      await (
        await this.conversation(session.conversation)
      ).entries({ minEntryId: settled.answer, maxEntryId: settled.answer }, 1, undefined, context)
    ).items[0];
    const text = (entry && roomMessage(entry)?.text) || "(an empty answer)";
    await this.send(room, session.id, text, `answer-${session.conversation}-${settled.answer}`);
  }

  /** Forwards the answers to the inputs sessions hadn't answered when the server last stopped. */
  private async forwardOpen(): Promise<void> {
    const { sessions } = await this.state();
    for (const record of (await this.harness.inspect(context)).submissions) {
      const session = sessions.find((session) => session.conversation === record.conversationId);
      const submission = session && record.type === "input" && (await this.harness.submission(record.id, context));
      if (session && submission) this.forward(session, submission);
    }
  }

  /**
   * Tells a room's manager something about its tasks, as the user. The change is made either way. A task taken away
   * doesn't open a closed room (`wake: false`); one given to it does.
   */
  private async tell(id: number, text: string, { wake = true } = {}): Promise<void> {
    const room = await this.room(id);
    if (room.closedAt && !wake) return;
    await this.send(room, "user", text).catch((error) => console.error(`[${this.config.name}]`, error));
  }

  /** Marks the room used now; the user's messages open it again when it was closed. */
  private async touch(id: number, open: boolean): Promise<void> {
    await this.harness.commit(async (tx) => {
      const room = (await tx.doc(StateDoc)).rooms.find((room) => room.id === id);
      if (!room) return;
      room.activeAt = Date.now();
      if (open) {
        delete room.closedAt;
        delete room.needsInput;
      }
    }, context);
  }

  private async conversation(id: number): Promise<Conversation> {
    const conversation = await this.harness.conversation(id as ConversationId, context);
    if (!conversation) throw new Error(`Conversation ${id} is missing.`);
    return conversation;
  }
}

/** A task in full, as managers read it. */
export function taskCard(task: Task): string {
  const room = task.room === undefined ? "" : `  #${task.room}`;
  return [
    `${task.id}  [${task.status}]${room}  ${task.title}`,
    ...(task.description ? ["", task.description] : []),
  ].join("\n");
}

function findTask(state: Pick<State, "tasks">, id: string): Task {
  const key = /^\d+$/.test(id) ? `t-${id}` : id.toLowerCase();
  const task = state.tasks.find((task) => task.id === key);
  if (!task) throw new BoardError(`No task "${id}".`);
  return task;
}

function findPage(state: Pick<State, "pages">, path: string): Page {
  const page = state.pages.find((page) => page.path === path);
  if (!page) throw new BoardError(`No page "${path}".`);
  return page;
}

async function latestText(tx: Tx, page: Page): Promise<string> {
  const conversationId = page.conversation as ConversationId;
  return (await tx.scanEntries({ conversationId }, 1)).items.find(PageEntry.is)?.data.text ?? "";
}

/** Saves `text` as the newest version of `page`, a draft in the caller's commit, and returns the page. */
async function save(tx: Tx, page: Page, by: string, text: string): Promise<Page> {
  const at = Date.now();
  await tx.appendEntry(PageEntry, page.conversation as ConversationId, { data: { text, by, at } });
  // Frontmatter fields go when an edit drops them.
  delete page.name;
  delete page.description;
  Object.assign(page, pageMeta(page.path, text), { editedBy: by, editedAt: at });
  return copy(page);
}
