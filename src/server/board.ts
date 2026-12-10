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
  removed,
  threadDeleted,
  unassigned,
} from "../events.ts";
import { address, matches } from "../format.ts";
import { splitModel } from "../models.ts";
import { PAGE_PATH, pageMeta, SKILLS_EXTENSION } from "../pages.ts";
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
      const context = thread === undefined ? undefined : findThread(state, thread);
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
      if (context) context.members = unique([...context.members, ...ids]);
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
    await this.notify(sessions, added(thread));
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

  /** Messages where every word of `query` appears, newest first, in `threads` (addresses) or in every thread. */
  async search(query: string, threads?: string[]): Promise<{ thread: string; message: Message }[]> {
    const state = await this.state();
    const scope = threads === undefined ? state.threads : threads.map((to) => findThread(state, to));
    const found: { thread: string; message: Message }[] = [];
    for (const thread of scope) {
      const conversation = await this.open(thread.conversation);
      let cursor: Cursor | undefined;
      do {
        const page = await conversation.entries({}, 500, cursor, this.context);
        for (const entry of page.items.filter(MessageEntry.is))
          if (matches(entry.data.text, query)) found.push({ thread: address(thread), message: entry.data });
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
      return save(tx, page, by, text);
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
      const conversationId = page.conversation as ConversationId;
      const text = (await tx.scanEntries({ conversationId }, 1)).items.find(PageEntry.is)?.data.text ?? "";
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
          ...(agent.skills.length ? [{ name: SKILLS_EXTENSION }] : []),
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

/** Saves `text` as the newest version of `page`, a draft in the caller's commit, and returns the page. */
async function save(tx: Tx, page: Page, by: string, text: string): Promise<Page> {
  const at = Date.now();
  await tx.appendEntry(PageEntry, page.conversation as ConversationId, { data: { text, by, at } });
  const { description, ...meta } = pageMeta(page.path, text);
  delete page.description;
  Object.assign(page, meta, description && { description }, { editedBy: by, editedAt: at });
  return copy(page);
}

/**
 * Appends a message to `thread`, a draft in the caller's commit, and returns who gets it: every member but the author,
 * or only the sessions it mentions (`@frontender-2`). A mention of a session that isn't in the thread fails, and
 * nothing is stored.
 */
async function post(tx: Tx, thread: Thread, author: string, text: string): Promise<string[]> {
  const mentioned = mentions(text);
  const outside = mentioned.filter((id) => !thread.members.includes(id));
  if (outside.length) throw new BoardError(`Not in ${address(thread)}: ${outside.join(", ")}. Nothing was sent.`);
  const at = Date.now();
  await tx.appendEntry(MessageEntry, thread.conversation as ConversationId, { data: { author, text, at } });
  thread.messages++;
  thread.updatedAt = at;
  return (mentioned.length ? mentioned : thread.members).filter((id) => id !== author);
}

/** Sessions a message mentions: `@frontender-2`. `@manager` isn't a session; words like `@types/bun` aren't mentions. */
function mentions(text: string): string[] {
  return unique([...text.matchAll(/(?<![\w@/])@([a-z][a-z0-9-]*-\d+)\b/g)].map((match) => match[1] as string));
}
