import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  ConversationIdle,
  type Cursor,
  configure,
  type Harness,
  LiveDoc,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Config } from "../config.ts";
import type {
  Agent,
  Board as BoardView,
  ConversationView,
  Exec,
  Message,
  Page,
  Sandbox,
  SandboxPath,
  Session,
  Task,
  Thread,
} from "../contract/index.ts";
import {
  added,
  assigned,
  changed,
  deleted,
  type Event,
  EventEntry,
  eventInput,
  MANAGER,
  pushed,
  removed,
  threadDeleted,
  unassigned,
} from "../events.ts";
import { address, matches } from "../format.ts";
import { splitModel } from "../models.ts";
import { PAGE_PATH, pageMeta, SKILLS_EXTENSION } from "../pages.ts";
import { boardHome } from "../paths.ts";
import { changes } from "./changes.ts";
import { BoardError } from "./errors.ts";
import { mcpExtensionName } from "./extensions/mcp.ts";
import { watchPath } from "./files.ts";
import { bundle, clone, git } from "./git.ts";
import type { Live } from "./live.ts";
import type { Vms } from "./sandbox.ts";
import { CODING_TOOLS } from "./sandbox-env.ts";
import { copy, MessageEntry, PageEntry, type State, StateDoc } from "./state.ts";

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

  /** Points every sandbox at its clone in `dir`, where the board's data moved; returns them. */
  async moveSandboxes(dir: string): Promise<Sandbox[]> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      for (const sandbox of state.sandboxes) sandbox.path = join(dir, sandbox.id);
      return copy(state.sandboxes);
    }, this.context);
  }

  /** The board now, then again after every change. A session is busy while its conversation has live tasks. */
  async *watch(signal?: AbortSignal): AsyncGenerator<BoardView> {
    const state = await this.harness.watchDoc(StateDoc, this.context);
    if (!state) return;
    const graph = await this.harness.watchTaskGraph(this.context);
    const running = this.vms.watch();
    const config = this.live.watch();

    for await (const _ of changes([state, graph, running, config], signal)) {
      const { name, cwd, statuses, labels, agents, channels, templates } = config.value;
      const { tasks, sessions, sandboxes, threads, pages } = state.value;
      const working = new Set(Object.values(graph.value.tasks).map((task) => task.conversationId as number));
      const busy = sessions.filter((session) => working.has(session.conversation)).map((session) => session.id);
      yield {
        name,
        cwd,
        statuses,
        labels,
        agents,
        channels,
        templates,
        tasks,
        sessions,
        sandboxes,
        threads,
        pages,
        busy,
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

  async createTask(title: string, description: string, status?: string, labels: string[] = []): Promise<Task> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      const task = {
        id: `t-${++state.last.task}`,
        title,
        description,
        status: status === undefined ? (this.config.statuses[0]?.name ?? "backlog") : this.status(status),
        labels: this.taskLabels(labels),
        assignees: [],
        createdAt: now,
        updatedAt: now,
      };
      state.tasks.push(task);
      return task;
    }, this.context);
  }

  /** Changes a task's title, description, status or labels; its assignees hear what changed. */
  async updateTask(
    id: string,
    change: Partial<Pick<Task, "title" | "description" | "status" | "labels">>,
  ): Promise<Task> {
    if (change.status !== undefined) this.status(change.status);
    if (change.labels !== undefined) change = { ...change, labels: this.taskLabels(change.labels) };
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

  /** Assigns a task to sessions; each gets it in full, with `thread` when it has the context, and joins it. */
  async assignTask(id: string, sessions: string[], thread?: string): Promise<Task> {
    const { task, where } = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = findTask(state, this.taskId(id));
      for (const session of sessions) findSession(state, session);
      const context = thread === undefined ? undefined : findThread(state, thread);
      task.assignees = unique([...task.assignees, ...sessions]);
      task.updatedAt = Date.now();
      if (context) context.members = unique([...context.members, ...sessions]);
      return copy({ task, where: context && address(context) });
    }, this.context);
    await this.notify(unique(sessions), assigned(task, where));
    return task;
  }

  /**
   * A new session of `agent`, idle until it gets work. In `sandbox` it has the coding tools, run in that VM; without
   * one it has none, only the board's tools, skills and MCP servers.
   */
  async createSession(name: string, sandbox?: string): Promise<Session> {
    const agent = this.agent(name);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const box = sandbox === undefined ? undefined : findSandbox(state, sandbox);
      const [provider, modelId] = splitModel(agent.model);
      const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
      await configure(tx, conversation.id, {
        model: { provider, modelId },
        extensions: {
          add: [
            ...(agent.skills.length ? [{ name: SKILLS_EXTENSION }] : []),
            ...agent.mcp.map((server) => ({ name: mcpExtensionName(server) })),
          ],
          ...(!box && { remove: [{ name: CODING_TOOLS }] }),
        },
        thinkingLevel: agent.thinking,
        // Instructions from pages are a prompt section instead, read again on every request.
        ...(typeof agent.instructions === "string" && { instructions: agent.instructions }),
        ...(box && { cwd: box.path }),
      });
      const number = (state.last.sessions[agent.name] ?? 0) + 1;
      state.last.sessions[agent.name] = number;
      const session: Session = {
        id: `${agent.name}-${number}`,
        agent: agent.name,
        conversation: conversation.id,
        ...(box && { sandbox: box.id }),
        startedAt: Date.now(),
      };
      state.sessions.push(session);
      return copy(session);
    }, this.context);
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
    const { templates, cwd, name } = this.config;
    const chosen = template === undefined ? templates[0] : templates.find((known) => known.name === template);
    if (!chosen)
      throw new BoardError(`No sandbox template "${template}". Templates: ${templates.map((t) => t.name).join(", ")}.`);
    return this.serially(async () => {
      const number = (await this.state()).last.sandbox + 1;
      const id = `sb-${number}`;
      const base = (await git(cwd, "rev-parse", "HEAD")).trim();
      const dir = join(boardHome(name).sandboxes, id);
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

  /**
   * Goes on with the session's last run where it stopped, when it ended without an answer: stopped, a model error, a
   * crash, a turn limit. Anything else has nothing to resume.
   */
  async resumeSession(id: string): Promise<void> {
    const conversation = await this.open(findSession(await this.state(), id).conversation);
    const live = await this.harness.snapshot(LiveDoc, conversation.id, this.context);
    if (live?.run) throw new BoardError(`${id} is working.`);
    if (!live?.runFailure) throw new BoardError(`${id} has nothing to resume: its last run answered.`);
    await conversation.submit({ type: "continue" }, this.context);
  }

  /** Waits for Pi Durable to delete conversations (earendil-works/pi#12562). */
  async deleteSession(): Promise<void> {
    throw new BoardError("Deleting sessions isn't supported yet.");
  }

  /** A page of a session's transcript, as a view: page 1 is the newest `size` entries and the live state. */
  async sessionPage(id: string, page = 1, size = 50): Promise<ConversationView> {
    const conversation = await this.open(findSession(await this.state(), id).conversation);
    const watch = await conversation.watch(this.context, { min: page * size });
    const view = watch.value;
    await watch.stop();
    return { ...view, entries: view.entries.slice(0, -((page - 1) * size) || undefined) };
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

  /** Starts a thread in `channel` with the manager's first message; `members` are in it from the start. */
  async createThread(channel: string, text: string, members: string[] = []): Promise<string> {
    const name = channel.replace(/^#/, "");
    if (!this.config.channels.some((known) => known.name === name)) throw new BoardError(`No channel "${channel}".`);
    const { thread, recipients } = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      for (const id of members) findSession(state, id);
      const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
      const now = Date.now();
      state.threads.push({
        id: ++state.last.thread,
        channel: name,
        conversation: conversation.id,
        members: unique(members),
        preview: text.replace(/\s+/g, " ").trim().slice(0, 100),
        messages: 0,
        createdAt: now,
        updatedAt: now,
      });
      // The draft just pushed, not the plain object: only changes to drafts are recorded.
      const thread = state.threads.at(-1) as Thread;
      return copy({ thread, recipients: await post(tx, thread, MANAGER, text) });
    }, this.context);
    await this.notify(recipients, { type: "message", by: MANAGER, where: address(thread), text });
    return address(thread);
  }

  /** Posts `text` in a thread (`api/23`, `23`) as `author`: the manager, or a session in it. See `post`. */
  async send(author: string, to: string, text: string): Promise<string> {
    const { thread, recipients } = await this.harness.commit(async (tx) => {
      const thread = findThread(await tx.doc(StateDoc), to);
      if (author !== MANAGER && !thread.members.includes(author))
        throw new BoardError(`${author} isn't in ${address(thread)}.`);
      return copy({ thread, recipients: await post(tx, thread, author, text) });
    }, this.context);
    await this.notify(recipients, { type: "message", by: author, where: address(thread), text });
    return address(thread);
  }

  /** Adds sessions to a thread; each hears of it. */
  async assignThread(to: string, sessions: string[]): Promise<Thread> {
    const thread = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      for (const id of sessions) findSession(state, id);
      const thread = findThread(state, to);
      thread.members = unique([...thread.members, ...sessions]);
      return copy(thread);
    }, this.context);
    // Being added doesn't start work: the next message in the thread does.
    await this.notify(sessions, added(thread), { wake: false });
    return thread;
  }

  /** Takes sessions out of a thread; each hears of it. */
  async unassignThread(to: string, sessions: string[]): Promise<Thread> {
    const thread = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      for (const id of sessions) findSession(state, id);
      const thread = findThread(state, to);
      thread.members = thread.members.filter((id) => !sessions.includes(id));
      return copy(thread);
    }, this.context);
    await this.notify(sessions, removed(thread), { wake: false });
    return thread;
  }

  /** Deletes a thread and its messages; its number isn't reused. Its members hear of it. */
  async deleteThread(to: string): Promise<Thread> {
    const thread = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const thread = copy(findThread(state, to));
      state.threads = state.threads.filter((known) => known.id !== thread.id);
      return thread;
    }, this.context);
    await this.notify(thread.members, threadDeleted(thread), { wake: false });
    return thread;
  }

  /** A thread by address: `api/23`, `#api/23` or `23`. */
  async thread(to: string): Promise<Thread> {
    return findThread(await this.state(), to);
  }

  /** A page of a thread's messages, oldest first: page 1 is the newest `size`, page 2 the ones before. */
  async messages(to: string, page = 1, size = 50): Promise<{ thread: Thread; messages: Message[] }> {
    const thread = findThread(await this.state(), to);
    const newest = await (await this.open(thread.conversation)).entries({}, page * size, undefined, this.context);
    const messages = newest.items
      .slice((page - 1) * size)
      .filter(MessageEntry.is)
      .map((entry) => entry.data)
      .reverse();
    return { thread, messages };
  }

  /**
   * Messages where every word of `query` appears and that others wrote mentioning `mentioning` (`manager`), each when
   * given; newest first, in `threads` (addresses) or in every thread.
   */
  async search(
    query?: string,
    threads?: string[],
    mentioning?: string,
  ): Promise<{ thread: string; message: Message }[]> {
    const state = await this.state();
    const scope = threads === undefined ? state.threads : threads.map((to) => findThread(state, to));
    const found: { thread: string; message: Message }[] = [];
    for (const thread of scope) {
      const conversation = await this.open(thread.conversation);
      let cursor: Cursor | undefined;
      do {
        const page = await conversation.entries({}, 500, cursor, this.context);
        for (const entry of page.items.filter(MessageEntry.is))
          if (
            (query === undefined || matches(entry.data.text, query)) &&
            (mentioning === undefined ||
              (entry.data.author !== mentioning && mentions(entry.data.text).includes(mentioning)))
          )
            found.push({ thread: address(thread), message: entry.data });
        cursor = page.next;
      } while (cursor);
    }
    return found.toSorted((a, b) => b.message.at - a.message.at);
  }

  /** A thread's newest messages now, then again after every message. Checks the thread before the stream starts. */
  async watchThread(to: string, signal?: AbortSignal): Promise<AsyncGenerator<Message[]>> {
    const conversation = await this.open(findThread(await this.state(), to).conversation);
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

  /** Pages under `under` (every page when absent) where every word of `query` is in the path, title or text. */
  async searchPages(query: string, under?: string): Promise<Page[]> {
    const pages = (await this.state()).pages.filter((page) => under === undefined || page.path.startsWith(`${under}/`));
    const found: Page[] = [];
    for (const page of pages)
      if (matches(`${page.path}\n${page.title}\n${await this.pageText(page)}`, query)) found.push(page);
    return found;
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

  /** Creates the page at `path`, or saves `text` as its new version, as `by`: a session id or the manager. */
  async writePage(by: string, path: string, text: string): Promise<Page> {
    requirePagePath(path);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      let page = state.pages.find((known) => known.path === path);
      if (!page) {
        page = await createPage(tx, state, by, path);
        state.pages.sort((a, b) => a.path.localeCompare(b.path));
      }
      return save(tx, page, by, text);
    }, this.context);
  }

  /** Saves a folder of pages together, without making a new version for unchanged text. */
  async importPages(by: string, input: { path: string; text: string }[]) {
    const paths = new Set<string>();
    for (const { path } of input) {
      requirePagePath(path);
      if (paths.has(path)) throw new BoardError(`More than one file maps to "${path}". Nothing imported.`);
      paths.add(path);
    }
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const pages = new Map(state.pages.map((page) => [page.path, page]));
      // Pi Durable doesn't allow table reads after the first write in a commit.
      const changed: { path: string; text: string; page?: Page }[] = [];
      for (const { path, text } of input) {
        const page = pages.get(path);
        if (!page || (await latestPageText(tx, page)) !== text) changed.push({ path, text, page });
      }
      let created = 0;
      for (const { path, text, page } of changed) {
        if (!page) created++;
        await save(tx, page ?? (await createPage(tx, state, by, path)), by, text);
      }
      if (created) state.pages.sort((a, b) => a.path.localeCompare(b.path));
      return { created, updated: changed.length - created, unchanged: input.length - changed.length };
    }, this.context);
  }

  /** The page at `path` and every page below it, from the same commit snapshot. */
  async exportPages(path: string): Promise<{ path: string; text: string }[]> {
    requirePagePath(path);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const pages = state.pages.filter((page) => page.path === path || page.path.startsWith(`${path}/`));
      if (!pages.length) throw new BoardError(`No pages at or under "${path}".`);
      const result = [];
      for (const page of pages) result.push({ path: page.path, text: await latestPageText(tx, page) });
      return result;
    }, this.context);
  }

  /**
   * Replaces text in a page, like a coding agent's edit tool: each `old` must appear exactly once in the page as it
   * is, and edits mustn't overlap. All of them are one version, read and saved in one commit, or none is.
   */
  async editPage(by: string, path: string, edits: { old: string; new: string }[]): Promise<Page> {
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const page = findPage(state, path);
      const text = await latestPageText(tx, page);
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
    }, this.context);
  }

  /** Deletes a page from the board, its versions too once Pi Durable deletes conversations. The pages under it stay. */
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

  /** What a sandbox changed since it started: commits, uncommitted work and new files; only `paths` when given. */
  async diff(id: string, paths: string[], stat: boolean): Promise<string> {
    const sandbox = findSandbox(await this.state(), id);
    // Records new files as intended to be added, so the diff shows them; nothing is staged.
    await this.vms.git(sandbox, "add", "--all", "--intent-to-add");
    const diff = await this.vms.git(sandbox, "diff", ...(stat ? ["--stat"] : []), sandbox.base, "--", ...paths);
    return diff.trimEnd() || "No changes.";
  }

  /** Runs `command` in the sandbox's VM, in its clone: output as it comes, then the exit code. `signal` kills it. */
  async exec(id: string, command: string, signal?: AbortSignal): Promise<AsyncGenerator<Exec>> {
    return this.vms.run(findSandbox(await this.state(), id), command, signal);
  }

  /**
   * Brings a sandbox's work to its branch in `cwd` (`board/sb-4`): commits what's pending in the sandbox, then fetches
   * the branch, fast-forward only. Git refuses when the branch is checked out in `cwd`; when the branch has commits
   * the sandbox doesn't, push first. Never touches `cwd`'s worktree. Returns the new commits with their files.
   */
  async pull(id: string): Promise<string> {
    const sandbox = findSandbox(await this.state(), id);
    const { cwd } = this.config;
    await this.commitAll(sandbox);
    const before = (
      await git(cwd, "rev-parse", "--verify", "--quiet", sandbox.branch).catch(() => sandbox.base)
    ).trim();
    // Reads the clone from the host: only git that writes in it runs in the VM.
    await git(cwd, "fetch", sandbox.path, `${sandbox.branch}:${sandbox.branch}`).catch((error: Error) => {
      if (!error.message.includes("non-fast-forward")) throw error;
      throw new BoardError(`${sandbox.branch} has commits ${id} doesn't. Push it first; the sessions there merge it.`);
    });
    const range = `${before}..${sandbox.branch}`;
    const commits = (await git(cwd, "log", "--format=%h %s", range)).trim();
    if (!commits) return `${sandbox.branch} already has ${id}'s work.`;
    const files = (await git(cwd, "diff", "--name-status", range)).trim();
    return `${sandbox.branch}, new:\n${commits}${files && `\n\nFiles:\n${files}`}`;
  }

  /**
   * Brings the branch in `cwd` (`board/sb-4`) into the sandbox: commits what's pending there, then merges. A conflict
   * stays in the sandbox's files for its sessions to resolve. Its sessions hear of it.
   */
  async push(id: string): Promise<string> {
    const state = await this.state();
    const sandbox = findSandbox(state, id);
    const { cwd } = this.config;
    // A bundle can't be empty: a branch with nothing past the base has nothing to bring.
    if ((await git(cwd, "rev-list", "--count", `${sandbox.base}..${sandbox.branch}`)).trim() === "0")
      return `${sandbox.id} already has ${sandbox.branch}.`;
    await this.commitAll(sandbox);
    // The VM can't reach `cwd`: the branch goes in as a bundle of what the sandbox started from on.
    const file = `/tmp/${sandbox.id}.bundle`;
    await this.vms.write(sandbox, file, await bundle(cwd, sandbox.branch, sandbox.base));
    await this.vms.git(sandbox, "fetch", "--quiet", file, sandbox.branch);
    const commits = (await this.vms.git(sandbox, "log", "--format=%s", "HEAD..FETCH_HEAD"))
      .trim()
      .split("\n")
      .filter(Boolean);
    if (!commits.length) return `${sandbox.id} already has ${sandbox.branch}.`;
    const conflicts = await this.vms.git(sandbox, "merge", "--no-edit", "FETCH_HEAD").then(
      () => [],
      async () => (await this.vms.git(sandbox, "diff", "--name-only", "--diff-filter=U")).trim().split("\n"),
    );
    const sessions = state.sessions.filter((session) => session.sandbox === id).map((session) => session.id);
    await this.notify(sessions, pushed(sandbox, commits, conflicts));
    const result = `Pushed ${commits.length} commits to ${sandbox.id}.`;
    return conflicts.length ? `${result} They conflict in ${conflicts.join(", ")}: its sessions resolve it.` : result;
  }

  /** Stops a sandbox's VM; the next command starts it again. */
  async stopSandbox(id: string): Promise<void> {
    await this.vms.stop(findSandbox(await this.state(), id));
  }

  /**
   * Deletes a sandbox: stops the sessions working in it, then removes its VM and clone. Its branch in `cwd` stays. Work
   * the branch doesn't have (uncommitted, or not pulled) needs `force`. Its sessions stay, without an environment.
   */
  async deleteSandbox(id: string, force: boolean): Promise<void> {
    await this.serially(async () => {
      const state = await this.state();
      const sandbox = findSandbox(state, id);
      if (!force) {
        // `--no-optional-locks`: only reads, so it may run on the host.
        const status = await git(sandbox.path, "--no-optional-locks", "status", "--porcelain");
        if (status.trim()) throw new BoardError(`${id} has uncommitted work. Pull it, or pass --force.`);
        const head = (await git(sandbox.path, "rev-parse", "HEAD")).trim();
        const pulled =
          head === sandbox.base ||
          (await git(this.config.cwd, "merge-base", "--is-ancestor", head, sandbox.branch).then(
            () => true,
            () => false,
          ));
        if (!pulled) throw new BoardError(`${id} has work ${sandbox.branch} doesn't. Pull it, or pass --force.`);
      }
      for (const session of state.sessions.filter((session) => session.sandbox === id))
        await (await this.open(session.conversation)).abort(this.context);
      await this.vms.remove(sandbox);
      await rm(sandbox.path, { recursive: true, force: true });
      await this.harness.commit(async (tx) => {
        const state = await tx.doc(StateDoc);
        state.sandboxes = state.sandboxes.filter((known) => known.id !== id);
      }, this.context);
    });
  }

  /** Commits everything pending in a sandbox, if anything is; never a conflict its sessions haven't resolved. */
  private async commitAll(sandbox: Sandbox): Promise<void> {
    if (!(await this.vms.git(sandbox, "status", "--porcelain")).trim()) return;
    const conflicts = (await this.vms.git(sandbox, "diff", "--name-only", "--diff-filter=U")).trim().split("\n");
    if (conflicts[0])
      throw new BoardError(`${sandbox.id} has a conflict in ${conflicts.join(", ")}: its sessions resolve it first.`);
    await this.vms.git(sandbox, "add", "--all");
    await this.vms.git(sandbox, "commit", "--quiet", "--message", `Work from ${sandbox.id}`);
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
    if (!agent) throw new BoardError(`No agent "${name}".`);
    return agent;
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

  private taskLabels(labels: string[]): string[] {
    for (const label of labels)
      if (!this.config.labels.some((known) => known.name === label)) throw new BoardError(`No label "${label}".`);
    return unique(labels).sort();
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

/** `api/23`, `#api/23` or `23`. */
function findThread(state: Pick<State, "threads">, to: string): Thread {
  const [channel, number] = to.replace(/^#/, "").split("/", 2);
  const thread = number
    ? state.threads.find((known) => known.channel === channel && String(known.id) === number)
    : state.threads.find((known) => String(known.id) === channel);
  if (!thread) throw new BoardError(`No thread "${to}". Threads look like api/23.`);
  return thread;
}

function findSession(state: Pick<State, "sessions">, id: string): Session {
  const session = state.sessions.find((session) => session.id === id);
  if (!session) throw new BoardError(`No session "${id}".`);
  return session;
}

function requirePagePath(path: string): void {
  if (!PAGE_PATH.test(path))
    throw new BoardError(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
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

/** Adds the page's conversation and returns its new draft record in the caller's commit. */
async function createPage(tx: Tx, state: State, by: string, path: string): Promise<Page> {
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
  // Only changes to drafts are recorded, so read the page back from the draft array.
  return state.pages.at(-1) as Page;
}

async function latestPageText(tx: Tx, page: Page): Promise<string> {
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

/**
 * Appends a message to `thread`, a draft in the caller's commit, and returns who gets it: every member but the author,
 * or only the sessions it mentions (`@frontender-2`). `@manager` reaches no session: the manager reads it in its inbox.
 * A mention of a session that isn't in the thread fails, and nothing is stored.
 */
async function post(tx: Tx, thread: Thread, author: string, text: string): Promise<string[]> {
  const mentioned = mentions(text);
  const outside = mentioned.filter((id) => id !== MANAGER && !thread.members.includes(id));
  if (outside.length) throw new BoardError(`Not in ${address(thread)}: ${outside.join(", ")}. Nothing was sent.`);
  const at = Date.now();
  await tx.appendEntry(MessageEntry, thread.conversation as ConversationId, { data: { author, text, at } });
  thread.messages++;
  thread.updatedAt = at;
  return (mentioned.length ? mentioned : thread.members).filter((id) => id !== author && id !== MANAGER);
}

/** Who a message mentions: sessions (`@frontender-2`) and `@manager`. Words like `@types/bun` aren't mentions. */
function mentions(text: string): string[] {
  const found = text.matchAll(/(?<![\w@/])@(manager|[a-z][a-z0-9-]*-\d+)\b/g);
  return unique([...found].map((match) => match[1] as string));
}
