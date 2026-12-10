import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  ConversationIdle,
  configure,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Config } from "../config.ts";
import type {
  Agent,
  Board as BoardView,
  ConversationView,
  Message,
  Page,
  Sandbox,
  SandboxPath,
  Session,
  Task,
  Thread,
} from "../contract/index.ts";
import { assigned, changed, deleted, type Event, EventEntry, eventInput, unassigned } from "../events.ts";
import { address } from "../format.ts";
import { splitModel } from "../models.ts";
import { PAGE_PATH, pageExtensions, pageMeta } from "../pages.ts";
import { project } from "../paths.ts";
import { changes } from "./changes.ts";
import { BoardError } from "./errors.ts";
import { mcpExtensionName } from "./extensions/mcp.ts";
import { watchPath } from "./files.ts";
import { clone, commitAll, git, isDirty, run } from "./git.ts";
import type { Live } from "./live.ts";
import type { Vms } from "./sandbox.ts";
import { copy, MessageEntry, PageEntry, type State, StateDoc } from "./state.ts";

export interface Assignment {
  task: Task;
  sessions: Session[];
}

/** The board's operations, over one open Harness. */
export class Board {
  /** Operations that add or remove sandboxes, one at a time: git and VM work can't be part of a commit. */
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly harness: Harness,
    private readonly live: Live<Config>,
    private readonly vms: Vms,
    private readonly context: Context,
  ) {}

  /** Opens the board, creating its state on first use. `config` is `board.yaml` as loaded, kept current by updates. */
  static async open(harness: Harness, config: Live<Config>, vms: Vms, context: Context): Promise<Board> {
    await harness.commit((tx) => tx.doc(StateDoc), context);
    return new Board(harness, config, vms, context);
  }

  private get config(): Config {
    return this.live.value;
  }

  /** The board now, then again after every change. A session is busy while its conversation has live tasks. */
  async *watch(signal?: AbortSignal): AsyncGenerator<BoardView> {
    const state = await this.harness.watchDoc(StateDoc, this.context);
    if (!state) return;
    const graph = await this.harness.watchTaskGraph(this.context);
    const running = this.vms.watch();
    const config = this.live.watch();

    for await (const _ of changes([state, graph, running, config], signal)) {
      const { name, cwd, statuses, agents, channels, templates } = config.value;
      const { tasks, sessions, sandboxes, threads, pages } = state.value;
      const working = new Set(Object.values(graph.value.tasks).map((task) => task.conversationId as number));
      const busy = sessions.filter((session) => working.has(session.conversation)).map((session) => session.id);
      yield {
        ...{ name, cwd, statuses, agents, channels, templates, tasks, sessions, sandboxes, threads, pages, busy },
        runningSandboxes: running.value,
      };
    }
  }

  /** Everything stored, as it is now. */
  async state(): Promise<Readonly<State>> {
    const state = await this.harness.snapshot(StateDoc, this.context);
    if (!state) throw new Error("The board has no state.");
    return state;
  }

  async task(id: string): Promise<Task> {
    return findTask(await this.state(), this.taskId(id));
  }

  async createTask(title: string, description: string, status?: string): Promise<Task> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      const task = {
        id: `t-${++state.last.task}`,
        title,
        description,
        status: status === undefined ? (this.config.statuses[0]?.name ?? "backlog") : this.status(status),
        assignees: [],
        createdAt: now,
        updatedAt: now,
      };
      state.tasks.push(task);
      return task;
    }, this.context);
  }

  /** Changes a task's title, description or status; its assignees hear what changed. */
  async updateTask(id: string, change: Partial<Pick<Task, "title" | "description" | "status">>): Promise<Task> {
    if (change.status !== undefined) this.status(change.status);
    const { task, event } = await this.harness.commit(async (tx) => {
      const task = findTask(await tx.doc(StateDoc), this.taskId(id));
      const before = copy(task);
      Object.assign(task, change);
      const event = changed(before, task);
      if (event) task.updatedAt = Date.now();
      return { task: copy(task), event };
    }, this.context);
    if (event) await this.notify(task.assignees, event);
    return task;
  }

  /** Deletes tasks for good; their ids aren't reused. Their assignees hear of it. */
  async deleteTasks(ids: string[]): Promise<Task[]> {
    const tasks = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const tasks = ids.map((id) => copy(findTask(state, this.taskId(id))));
      state.tasks = state.tasks.filter((task) => !tasks.some((gone) => gone.id === task.id));
      return tasks;
    }, this.context);
    for (const task of tasks) await this.notify(task.assignees, deleted(task), { wake: false });
    return tasks;
  }

  /**
   * Assigns a task to sessions, and to agents, which start new sessions. New sessions work in `sandbox`, else where the
   * named sessions work. Each session named gets the task in full, with `thread` when it has the context; they become
   * members of it.
   */
  async assignTask(id: string, to: string[], sandbox?: string, thread?: string): Promise<Assignment> {
    const { task, sessions, where } = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = findTask(state, this.taskId(id));
      const context = thread === undefined ? undefined : this.thread(state, thread);
      const targets = unique(to).map(
        (name) => state.sessions.find((session) => session.id === name) ?? this.agent(name),
      );
      const existing = targets.filter((target) => "conversation" in target);
      const stray = existing.find((session) => !session.sandbox);
      if (stray) throw new BoardError(`${stray.id} is from before sandboxes and can't work. Assign its agent instead.`);

      const home = sandbox ?? existing[0]?.sandbox;
      const other = existing.find((session) => session.sandbox !== home);
      if (other) throw new BoardError(`${other.id} works in ${other.sandbox}, not ${home}.`);
      if (home === undefined)
        throw new BoardError("Name a sandbox: --sandbox sb-4, or create one with `board sandbox create [template]`.");
      const box = findSandbox(state, home);

      const sessions: Session[] = [];
      for (const target of targets)
        sessions.push("conversation" in target ? target : await this.startSession(tx, state, target, box));
      const ids = sessions.map((session) => session.id);
      task.assignees = unique([...task.assignees, ...ids]);
      task.updatedAt = Date.now();
      if (context) context.subscribers = unique([...context.subscribers, ...ids]);
      return copy({ task, sessions, where: context && address(context) });
    }, this.context);
    await this.notify(
      sessions.map((session) => session.id),
      assigned(task, where),
    );
    return { task, sessions };
  }

  /** Takes sessions off a task; the sessions stay, and hear of it. */
  async unassignTask(id: string, from: string[]): Promise<Task> {
    const task = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = findTask(state, this.taskId(id));
      for (const session of from) findSession(state, session);
      task.assignees = task.assignees.filter((session) => !from.includes(session));
      task.updatedAt = Date.now();
      return copy(task);
    }, this.context);
    await this.notify(from, unassigned(task), { wake: false });
    return task;
  }

  /**
   * A new sandbox from `template` (the first by default): a clone of the commit checked out in `cwd` on its own branch,
   * its VM, and the template's setup run once in it. When any step fails, all of it is removed again. Returns the
   * sandbox and the setup's output.
   */
  async createSandbox(template?: string): Promise<{ sandbox: Sandbox; setup: string }> {
    const { templates, cwd, root } = this.config;
    const chosen = template === undefined ? templates[0] : templates.find((known) => known.name === template);
    if (!chosen)
      throw new BoardError(`No sandbox template "${template}". Templates: ${templates.map((t) => t.name).join(", ")}.`);
    return this.serially(async () => {
      const number = (await this.state()).last.sandbox + 1;
      const id = `sb-${number}`;
      const base = (await git(cwd, "rev-parse", "HEAD")).trim();
      const dir = join(project(root).sandboxes, id);
      // A folder left by a failed attempt goes; git clones only into an empty one.
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      // The VM mounts the real path: on macOS, /tmp is /private/tmp.
      const sandbox = {
        id,
        template: chosen.name,
        branch: `board/${id}`,
        path: await realpath(dir),
        base,
        createdAt: Date.now(),
      };
      try {
        await clone(cwd, sandbox.path, sandbox.branch, sandbox.base);
        await this.vms.vm(sandbox);
        let setup = "";
        if (chosen.setup) {
          const result = await this.vms.shell(sandbox, chosen.setup);
          setup = result.output;
          if (result.code !== 0)
            throw new BoardError(`Setup failed (exit ${result.code}); ${id} was removed.\n${setup.trimEnd()}`);
        }
        await this.harness.commit(async (tx) => {
          const state = await tx.doc(StateDoc);
          state.sandboxes.push(sandbox);
          state.last.sandbox = number;
        }, this.context);
        return { sandbox, setup };
      } catch (error) {
        await this.vms.remove(sandbox).catch(() => {});
        await rm(sandbox.path, { recursive: true, force: true });
        throw error;
      }
    });
  }

  /** Stops the session's current run. The session stays, ready for the next input. */
  async stopSession(id: string): Promise<void> {
    await (await this.open(findSession(await this.state(), id).conversation)).abort(this.context);
  }

  /** A session's transcript now, then again after every change. Checks the session before the stream starts. */
  async watchSession(id: string, signal?: AbortSignal): Promise<AsyncGenerator<ConversationView>> {
    const conversation = await this.open(findSession(await this.state(), id).conversation);
    const watch = await conversation.watch(this.context);
    return (async function* () {
      for await (const _ of changes([watch], signal)) yield watch.value;
    })();
  }

  /** The session that `conversation` belongs to. */
  async sessionOf(conversation: number): Promise<Session> {
    const session = (await this.state()).sessions.find((session) => session.conversation === conversation);
    if (!session) throw new BoardError("This conversation is not a board session.");
    return session;
  }

  /**
   * Posts `text` to a thread (`api/23`, `23`) or to a new thread in a channel (`api`), and returns the thread's address.
   * The `subscribe` sessions, and the author when it's a session, follow the thread from now on. Every subscriber but
   * the author gets the message as input: it starts a run, or steers the one under way.
   */
  async send(author: string, to: string, text: string, subscribe: string[] = []): Promise<string> {
    const { thread, recipients } = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      for (const id of subscribe) findSession(state, id);
      const now = Date.now();
      const found = this.locate(state, to);
      if ("channel" in found) {
        const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
        state.threads.push({
          id: ++state.last.thread,
          channel: found.channel,
          conversation: conversation.id,
          subscribers: [],
          preview: text.replace(/\s+/g, " ").trim().slice(0, 100),
          messages: 0,
          createdAt: now,
          updatedAt: now,
        });
      }
      // The draft just pushed, not the plain object: only changes to drafts are recorded.
      const thread = "thread" in found ? found.thread : (state.threads.at(-1) as Thread);
      await tx.appendEntry(MessageEntry, thread.conversation as ConversationId, { data: { author, text, at: now } });
      thread.messages++;
      thread.updatedAt = now;
      const authors = state.sessions.some((session) => session.id === author) ? [author] : [];
      thread.subscribers = unique([...thread.subscribers, ...subscribe, ...authors]);
      const recipients = state.sessions.filter((s) => s.id !== author && thread.subscribers.includes(s.id));
      return copy({ thread, recipients });
    }, this.context);

    const where = address(thread);
    await this.notify(
      recipients.map((session) => session.id),
      { type: "message", by: author, where, text },
    );
    return where;
  }

  /** Makes `session` follow a thread, or stop following it; returns the thread's address. */
  async subscribe(to: string, session: string, follow: boolean): Promise<string> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      findSession(state, session);
      const thread = this.thread(state, to);
      const others = thread.subscribers.filter((id) => id !== session);
      thread.subscribers = follow ? [...others, session] : others;
      return address(thread);
    }, this.context);
  }

  /** A thread's newest messages, oldest first. */
  async messages(to: string, limit = 50): Promise<Message[]> {
    const thread = this.thread(await this.state(), to);
    const page = await (await this.open(thread.conversation)).entries({}, limit, undefined, this.context);
    return page.items
      .filter(MessageEntry.is)
      .map((entry) => entry.data)
      .reverse();
  }

  /** A thread's newest messages now, then again after every message. Checks the thread before the stream starts. */
  async watchThread(to: string, signal?: AbortSignal): Promise<AsyncGenerator<Message[]>> {
    const conversation = await this.open(this.thread(await this.state(), to).conversation);
    const watch = await conversation.watch(this.context);
    return (async function* () {
      for await (const _ of changes([watch], signal)) {
        yield watch.value.entries.filter(MessageEntry.is).map((entry) => entry.data);
      }
    })();
  }

  /** A page and its text. */
  async page(path: string): Promise<{ page: Page; text: string }> {
    const page = findPage(await this.state(), path);
    return { page, text: await this.pageText(page) };
  }

  /** A page's text now, then again after every edit. Checks the page before the stream starts. */
  async watchPage(path: string, signal?: AbortSignal): Promise<AsyncGenerator<string>> {
    const conversation = await this.open(findPage(await this.state(), path).conversation);
    const watch = await conversation.watch(this.context);
    return (async function* () {
      for await (const _ of changes([watch], signal)) {
        yield watch.value.entries.filter(PageEntry.is).at(-1)?.data.text ?? "";
      }
    })();
  }

  /**
   * Creates the page at `path`, or saves a new version of it, as `by` (a session id or the manager). `text` is the new
   * text, or a change to the newest one, made in the same commit so a concurrent edit can't be lost.
   */
  async writePage(by: string, path: string, text: string | ((current: string) => string)): Promise<Page> {
    if (!PAGE_PATH.test(path))
      throw new BoardError(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      let page = state.pages.find((known) => known.path === path);
      if (!page) {
        const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
        state.pages.push({
          path,
          title: path,
          links: [],
          conversation: conversation.id,
          createdBy: by,
          editedBy: by,
          createdAt: now,
          editedAt: now,
        });
        // The draft just pushed: only changes to drafts are recorded.
        page = state.pages.at(-1) as Page;
        state.pages.sort((a, b) => a.path.localeCompare(b.path));
      }
      const conversationId = page.conversation as ConversationId;
      let next = text;
      if (typeof next === "function") {
        const newest = (await tx.scanEntries({ conversationId }, 1)).items.find(PageEntry.is);
        next = next(newest?.data.text ?? "");
      }
      await tx.appendEntry(PageEntry, conversationId, { data: { text: next, by, at: now } });
      const { description, ...meta } = pageMeta(path, next);
      delete page.description;
      Object.assign(page, meta, description && { description }, { editedBy: by, editedAt: now });
      return copy(page);
    }, this.context);
  }

  /** Deletes a page from the board; its versions stay in storage. The pages under it stay. */
  async deletePage(path: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      findPage(state, path);
      state.pages = state.pages.filter((page) => page.path !== path);
    }, this.context);
  }

  /** The newest version of a page. */
  async pageText(page: Page): Promise<string> {
    const versions = await (await this.open(page.conversation)).entries({}, 1, undefined, this.context);
    return versions.items.find(PageEntry.is)?.data.text ?? "";
  }

  /** A folder or file in a sandbox's clone now, then again after every change. */
  async watchSandbox(id: string, path: string, signal?: AbortSignal): Promise<AsyncGenerator<SandboxPath>> {
    return watchPath(findSandbox(await this.state(), id).path, path, signal);
  }

  /** What a sandbox changed since it started: commits, uncommitted work and new files. */
  async diff(id: string, stat: boolean): Promise<string> {
    const sandbox = findSandbox(await this.state(), id);
    // Records new files as intended to be added, so the diff shows them; nothing is staged.
    await git(sandbox.path, "add", "--all", "--intent-to-add");
    const diff = await git(sandbox.path, "diff", ...(stat ? ["--stat"] : []), sandbox.base);
    return diff.trimEnd() || "No changes.";
  }

  /**
   * Commits a sandbox's pending work on its branch, then merges the branch into the branch checked out in `cwd`.
   * Refuses while its sessions work and when `cwd` has changes; on a conflict, nothing changes in `cwd`.
   */
  async merge(id: string, message?: string): Promise<string> {
    return this.serially(async () => {
      const sandbox = await this.idleSandbox(id);
      const { cwd } = this.config;
      if (await isDirty(cwd)) throw new BoardError(`${cwd} has uncommitted changes. Commit or stash them first.`);
      await commitAll(sandbox.path, message ?? `Work from ${sandbox.id}`);
      const into = (await git(cwd, "branch", "--show-current")).trim() || "HEAD";
      await git(cwd, "fetch", "--quiet", sandbox.path, `+${sandbox.branch}:${sandbox.branch}`);
      try {
        await git(cwd, "merge", "--no-ff", "--message", `Merge ${sandbox.branch}`, sandbox.branch);
      } catch {
        await git(cwd, "merge", "--abort").catch(() => {});
        throw new BoardError(
          `${sandbox.branch} conflicts with ${into}; nothing changed. Merge ${into} into ${sandbox.branch} in ${sandbox.id} (or have its sessions do it), then merge again.`,
        );
      }
      return `Merged ${sandbox.branch} into ${into}.`;
    });
  }

  /**
   * Commits a sandbox's pending work, pushes its branch to `origin` of `cwd` with the user's credentials, and opens a
   * pull request with `gh`. Returns its URL. Refuses while its sessions work.
   */
  async pullRequest(id: string, title?: string, body?: string): Promise<string> {
    return this.serially(async () => {
      const sandbox = await this.idleSandbox(id);
      const { cwd } = this.config;
      await commitAll(sandbox.path, title ?? `Work from ${sandbox.id}`);
      const origin = (await git(cwd, "remote", "get-url", "origin")).trim();
      await git(sandbox.path, "push", "--quiet", origin, `${sandbox.branch}:${sandbox.branch}`);
      const text = title === undefined ? ["--fill"] : ["--title", title, "--body", body ?? ""];
      return (await run(cwd, ["gh", "pr", "create", "--head", sandbox.branch, ...text])).trim();
    });
  }

  /** Stops a sandbox's VM; the next command starts it again. */
  async stopSandbox(id: string): Promise<void> {
    await this.vms.stop(findSandbox(await this.state(), id));
  }

  /**
   * Deletes a sandbox: its VM, clone and branch in `cwd`. Refuses while its sessions work, and unmerged work unless
   * `force`. Its sessions stay, without an environment.
   */
  async deleteSandbox(id: string, force: boolean): Promise<void> {
    await this.serially(async () => {
      const sandbox = await this.idleSandbox(id);
      if (!force) {
        if (await isDirty(sandbox.path)) throw new BoardError(`${id} has uncommitted work. Merge it, or pass --force.`);
        const head = (await git(sandbox.path, "rev-parse", "HEAD")).trim();
        const merged = await git(this.config.cwd, "merge-base", "--is-ancestor", head, "HEAD").then(
          () => true,
          () => false,
        );
        if (!merged) throw new BoardError(`${sandbox.branch} isn't merged. Merge it, or pass --force.`);
      }
      await this.vms.remove(sandbox);
      await rm(sandbox.path, { recursive: true, force: true });
      await git(this.config.cwd, "branch", "-D", sandbox.branch).catch(() => {});
      await this.harness.commit(async (tx) => {
        const state = await tx.doc(StateDoc);
        state.sandboxes = state.sandboxes.filter((known) => known.id !== id);
      }, this.context);
    });
  }

  /** The sandbox `conversation` works in, if any. */
  async sandboxOf(conversation: number): Promise<Sandbox | undefined> {
    const state = await this.state();
    const session = state.sessions.find((session) => session.conversation === conversation);
    return state.sandboxes.find((sandbox) => sandbox.id === session?.sandbox);
  }

  /** `3`, `t-3` or `T-3`: `t-3`. */
  private taskId(id: string): string {
    return /^\d+$/.test(id) ? `t-${id}` : id.toLowerCase();
  }

  /** The agent of `session`, as `board.yaml` has it now. */
  agentOf(session: Session): Agent | undefined {
    return this.config.agents.find((agent) => agent.name === session.agent);
  }

  private agent(name: string): Agent {
    const agent = this.config.agents.find((agent) => agent.name === name);
    if (!agent) throw new BoardError(`No session or agent "${name}".`);
    return agent;
  }

  /** `api/23`, `#api/23` or `23`: that thread; `api` or `#api`: a new thread in that channel. */
  private locate(state: Pick<State, "threads">, to: string): { thread: Thread } | { channel: string } {
    const name = to.replace(/^#/, "");
    const [channel, number] = name.includes("/")
      ? name.split("/", 2)
      : /^\d+$/.test(name)
        ? [undefined, name]
        : [name, undefined];
    if (number === undefined) {
      if (!this.config.channels.some((known) => known.name === channel))
        throw new BoardError(`No channel "${channel}".`);
      return { channel: channel as string };
    }
    const thread = state.threads.find(
      (t) => String(t.id) === number && (channel === undefined || t.channel === channel),
    );
    if (!thread) throw new BoardError(`No thread "${to}".`);
    return { thread };
  }

  private thread(state: Pick<State, "threads">, to: string): Thread {
    const found = this.locate(state, to);
    if ("channel" in found) throw new BoardError(`"${to}" is a channel. Name a thread: ${found.channel}/23.`);
    return found.thread;
  }

  private async open(id: number): Promise<Conversation> {
    const conversation = await this.harness.conversation(id as ConversationId, this.context);
    if (!conversation) throw new Error(`Conversation ${id} is missing.`);
    return conversation;
  }

  /**
   * Gives each session the event as input: it steers a run under way, or starts one. Without `wake`, an idle session
   * isn't woken: the event waits in its transcript for its next run. Sent after the change is stored, so a crash between
   * the two loses the event, not the change.
   */
  private async notify(sessions: string[], event: Event, { wake = true } = {}): Promise<void> {
    const state = await this.state();
    const draft = { type: "input", content: eventInput(event), entry: { kind: EventEntry.kind, data: event } } as const;
    for (const id of sessions) {
      const conversation = await this.open(findSession(state, id).conversation);
      try {
        await conversation.submit({ ...draft, whenBusy: "steer", ...(!wake && { whenIdle: "reject" }) }, this.context);
      } catch (error) {
        if (!(error instanceof ConversationIdle)) throw error;
        const message = { role: "user", content: draft.content, timestamp: Date.now() } as const;
        await conversation.submit({ type: "write", entry: { ...draft.entry, model: [message] } }, this.context);
      }
    }
  }

  /** `status`, when `board.yaml` has it. */
  private status(status: string): string {
    if (!this.config.statuses.some((known) => known.name === status)) throw new BoardError(`No status "${status}".`);
    return status;
  }

  /** Creates a conversation for a new session of `agent` working in `sandbox`, inside the caller's commit. */
  private async startSession(tx: Tx, state: State, agent: Agent, sandbox: Sandbox): Promise<Session> {
    const [provider, modelId] = splitModel(agent.model);
    const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await configure(tx, conversation.id, {
      model: { provider, modelId },
      extensions: {
        add: [
          ...pageExtensions(agent).map((name) => ({ name })),
          ...agent.mcp.map((server) => ({ name: mcpExtensionName(server) })),
        ],
      },
      thinkingLevel: agent.thinking,
      // Instructions from pages are a prompt section instead, read again on every request.
      ...(typeof agent.instructions === "string" && { instructions: agent.instructions }),
      cwd: sandbox.path,
    });
    const number = (state.last.sessions[agent.name] ?? 0) + 1;
    state.last.sessions[agent.name] = number;
    const session = {
      id: `${agent.name}-${number}`,
      agent: agent.name,
      conversation: conversation.id,
      sandbox: sandbox.id,
      startedAt: Date.now(),
    };
    state.sessions.push(session);
    return session;
  }

  /** The sandbox `id`, when none of its sessions works. */
  private async idleSandbox(id: string): Promise<Sandbox> {
    const state = await this.state();
    const sandbox = findSandbox(state, id);
    const { tasks } = await this.harness.inspect(this.context);
    const working = new Set(tasks.map((task) => task.record.conversationId as number));
    const busy = state.sessions.filter((s) => s.sandbox === id && working.has(s.conversation));
    if (busy.length) throw new BoardError(`${busy.map((s) => s.id).join(", ")} still working in ${id}.`);
    return sandbox;
  }

  /** Runs `work` once the work queued before it is done. */
  private serially<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => {});
    return run;
  }
}

function findTask(state: Pick<State, "tasks">, id: string): Task {
  const task = state.tasks.find((task) => task.id === id);
  if (!task) throw new BoardError(`No task "${id}".`);
  return task;
}

function findSession(state: Pick<State, "sessions">, id: string): Session {
  const session = state.sessions.find((session) => session.id === id);
  if (!session) throw new BoardError(`No session "${id}".`);
  return session;
}

function findPage(state: Pick<State, "pages">, path: string): Page {
  const page = state.pages.find((page) => page.path === path);
  if (!page) throw new BoardError(`No page "${path}".`);
  return page;
}

function findSandbox(state: Pick<State, "sandboxes">, id: string): Sandbox {
  const sandbox = state.sandboxes.find((sandbox) => sandbox.id === id);
  if (!sandbox) throw new BoardError(`No sandbox "${id}".`);
  return sandbox;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}
