import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, configure, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type Config, MANAGER } from "../config.ts";
import {
  type Agent,
  type Board as BoardView,
  type ConversationView,
  type Page,
  type Sandbox,
  type Session,
  sessionName,
  type Task,
} from "../contract/index.ts";
import { matches } from "../format.ts";
import { splitModel } from "../models.ts";
import { PAGE_PATH, pageMeta, SKILLS_EXTENSION } from "../pages.ts";
import { boardHome } from "../paths.ts";
import { changes } from "./changes.ts";
import { BoardError } from "./errors.ts";
import { MANAGER_EXTENSION } from "./extensions/manager.ts";
import { mcpExtensionName } from "./extensions/mcp.ts";
import { clone, gh, git } from "./git.ts";
import type { Live } from "./live.ts";
import type { Vms } from "./sandbox.ts";
import { copy, PageEntry, type State, StateDoc } from "./state.ts";

/** What the manager or a task change may set on a task. */
export type TaskChange = Partial<Pick<Task, "title" | "description" | "status" | "labels" | "assignees">>;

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

  /** `board.yaml` as loaded now. */
  get config(): Config {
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

  /**
   * The board now, then again after every change. A session is busy while its conversation has a live task that isn't
   * background. A sandbox waits for the developer once nothing in it works, its agents and the deliveries of their
   * answers included, and its manager wrote after the developer last read it: an answer, or a failed run.
   */
  async *watch(signal?: AbortSignal): AsyncGenerator<BoardView> {
    const state = await this.harness.watchDoc(StateDoc, this.context);
    if (!state) return;
    const graph = await this.harness.watchTaskGraph(this.context);
    const running = this.vms.watch();
    const config = this.live.watch();
    /** When each idle manager last wrote, read once each time it goes idle. */
    const answered = new Map<number, number>();

    for await (const _ of changes([state, graph, running, config], signal)) {
      const { name, cwd, statuses, labels, agents, templates } = config.value;
      const { tasks, sessions, sandboxes, pages } = state.value;
      const live = Object.values(graph.value.tasks);
      const working = new Set(live.filter((task) => !task.background).map((task) => task.conversationId as number));
      const active = new Set(live.map((task) => task.conversationId as number));
      const busy = sessions.filter((session) => working.has(session.conversation)).map((session) => session.id);
      const waiting: Record<string, number> = {};
      for (const sandbox of sandboxes) {
        const manager = managerOf(state.value, sandbox.id);
        const own = sessions.filter((session) => session.sandbox === sandbox.id);
        if (!manager || own.some((session) => active.has(session.conversation))) {
          if (manager) answered.delete(manager.conversation);
          continue;
        }
        const at = answered.get(manager.conversation) ?? (await this.lastWritten(manager.conversation));
        if (at === undefined) continue;
        answered.set(manager.conversation, at);
        if (at > (sandbox.readAt ?? 0)) waiting[sandbox.id] = at;
      }
      yield {
        name,
        cwd,
        statuses,
        labels,
        agents,
        templates,
        tasks,
        sessions,
        sandboxes,
        pages,
        busy,
        waiting,
        runningSandboxes: running.value,
      };
    }
  }

  /** When the conversation's newest message was written; undefined before its first. */
  private async lastWritten(conversation: number): Promise<number | undefined> {
    const newest = await (await this.open(conversation)).entries({}, 20, undefined, this.context);
    for (const entry of newest.items) {
      const at = (entry.model?.[0] as { timestamp?: number } | undefined)?.timestamp;
      if (at !== undefined) return at;
    }
    return undefined;
  }

  /** Everything stored, as it is now. */
  async state(): Promise<Readonly<State>> {
    const state = await this.harness.snapshot(StateDoc, this.context);
    if (!state) throw new Error("The board has no state.");
    return state;
  }

  // ── the developer's work ───────────────────────────────────────────────────

  /**
   * Starts a piece of the developer's work: a new sandbox from the first template, its manager, and `text` as the
   * manager's first input. Its first line is the title.
   */
  async startWork(text: string): Promise<Sandbox> {
    const sandbox = await this.createSandbox(text.trim().split("\n")[0] ?? "");
    await this.send(sandbox.id, text);
    return sandbox;
  }

  /** The developer's message to a sandbox's manager: it steers a run under way, or starts one. */
  async send(id: string, text: string): Promise<void> {
    const manager = await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      return copy(managerOf(state, findSandbox(state, id).id) ?? (await this.addSession(tx, id, MANAGER)));
    }, this.context);
    await (await this.open(manager.conversation)).submit(
      { type: "input", content: text, whenBusy: "steer" },
      this.context,
    );
  }

  /** The developer has read the sandbox's manager up to now. */
  async read(id: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      findSandbox(await tx.doc(StateDoc), id).readAt = Date.now();
    }, this.context);
  }

  /**
   * A new session of `name` in a sandbox, in the caller's commit `tx`: `sb-8/engineer-3`, numbered after the agent's
   * sessions there; the manager is `sb-8/manager`, one per sandbox.
   */
  async addSession(tx: Tx, id: string, name: string): Promise<Session> {
    const agent = this.agent(name);
    const state = await tx.doc(StateDoc);
    const box = findSandbox(state, id);
    const count = state.sessions.filter((session) => session.sandbox === box.id && session.agent === agent.name).length;
    const [provider, modelId] = splitModel(agent.model);
    const conversation = await tx.createConversation({ ownership: { kind: "ownerless" } });
    await configure(tx, conversation.id, {
      model: { provider, modelId },
      extensions: {
        add: [
          ...(agent.name === MANAGER ? [{ name: MANAGER_EXTENSION }] : []),
          ...(agent.skills.length ? [{ name: SKILLS_EXTENSION }] : []),
          ...agent.mcp.map((server) => ({ name: mcpExtensionName(server) })),
        ],
      },
      thinkingLevel: agent.thinking,
      // Instructions from pages are a prompt section instead, read again on every request.
      ...(typeof agent.instructions === "string" && { instructions: agent.instructions }),
      cwd: box.path,
    });
    const session: Session = {
      id: `${box.id}/${agent.name === MANAGER ? MANAGER : `${agent.name}-${count + 1}`}`,
      agent: agent.name,
      conversation: conversation.id,
      sandbox: box.id,
      startedAt: Date.now(),
    };
    state.sessions.push(session);
    return session;
  }

  /** The session called `name` in a sandbox (`engineer-3`). */
  async sessionNamed(id: string, name: string): Promise<Session> {
    const session = (await this.state()).sessions.find((s) => s.sandbox === id && sessionName(s.id) === name);
    if (!session) throw new BoardError(`No session "${name}" in this sandbox.`);
    return session;
  }

  /** A session's transcript now, then again after every change. Checks the session before the stream starts. */
  async watchSession(id: string, signal?: AbortSignal): Promise<AsyncGenerator<ConversationView>> {
    const session = (await this.state()).sessions.find((known) => known.id === id);
    if (!session) throw new BoardError(`No session "${id}".`);
    const watch = await (await this.open(session.conversation)).watch(this.context);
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

  /** The sandbox `conversation` works in, if any. */
  async sandboxOf(conversation: number): Promise<Sandbox | undefined> {
    const state = await this.state();
    const session = state.sessions.find((session) => session.conversation === conversation);
    return state.sandboxes.find((sandbox) => sandbox.id === session?.sandbox);
  }

  /** The agent of `session`, as `board.yaml` has it now. */
  agentOf(session: Session): Agent | undefined {
    return this.config.agents.find((agent) => agent.name === session.agent);
  }

  // ── tasks ──────────────────────────────────────────────────────────────────

  async task(id: string): Promise<Task> {
    return findTask(await this.state(), taskId(id));
  }

  async createTask(title: string, description: string, change: TaskChange = {}): Promise<Task> {
    const checked = await this.checked(change);
    return this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      const task: Task = {
        id: `t-${++state.last.task}`,
        title,
        description,
        status: this.config.statuses[0]?.name ?? "backlog",
        labels: [],
        assignees: [],
        ...checked,
        createdAt: now,
        updatedAt: now,
      };
      state.tasks.push(task);
      return task;
    }, this.context);
  }

  /** Changes what's given of a task. */
  async updateTask(id: string, change: TaskChange): Promise<Task> {
    const checked = await this.checked(change);
    return this.harness.commit(async (tx) => {
      const task = findTask(await tx.doc(StateDoc), taskId(id));
      Object.assign(task, checked, { updatedAt: Date.now() });
      return copy(task);
    }, this.context);
  }

  /** `change` with its status, labels and assignees checked against `board.yaml` and the sessions. */
  private async checked(change: TaskChange): Promise<TaskChange> {
    const { statuses, labels } = this.config;
    if (change.status !== undefined && !statuses.some((known) => known.name === change.status))
      throw new BoardError(`No status "${change.status}". Statuses: ${statuses.map((s) => s.name).join(", ")}.`);
    for (const label of change.labels ?? [])
      if (!labels.some((known) => known.name === label)) throw new BoardError(`No label "${label}".`);
    const { sessions } = await this.state();
    for (const id of change.assignees ?? [])
      if (!sessions.some((session) => session.id === id)) throw new BoardError(`No session "${id}".`);
    return {
      ...change,
      ...(change.labels && { labels: unique(change.labels).sort() }),
      ...(change.assignees && { assignees: unique(change.assignees) }),
    };
  }

  // ── sandboxes ──────────────────────────────────────────────────────────────

  /**
   * A new sandbox from the first template: a clone of the commit checked out in `cwd` on its own branch, its VM, and
   * the template's setup run once in it. When any step fails, all of it is removed again.
   */
  private async createSandbox(title: string): Promise<Sandbox> {
    const { templates, cwd, name } = this.config;
    const template = templates[0];
    if (!template) throw new BoardError("board.yaml has no sandbox template.");
    return this.serially(async () => {
      const number = (await this.state()).last.sandbox + 1;
      const id = `sb-${number}`;
      const base = (await git(cwd, "rev-parse", "HEAD")).trim();
      const dir = join(boardHome(name).sandboxes, id);
      // A folder left by a failed attempt goes; git clones only into an empty one.
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      // The VM mounts the real path: on macOS, /tmp is /private/tmp.
      const sandbox: Sandbox = {
        id,
        title,
        template: template.name,
        branch: `board/${id}`,
        path: await realpath(dir),
        base,
        createdAt: Date.now(),
      };
      try {
        await clone(cwd, sandbox.path, sandbox.branch, sandbox.base);
        await this.vms.vm(sandbox);
        if (template.setup) {
          const { code, output } = await this.vms.shell(sandbox, template.setup);
          if (code !== 0) throw new BoardError(`Setup failed (exit ${code}):\n${output.trimEnd()}`);
        }
        await this.harness.commit(async (tx) => {
          const state = await tx.doc(StateDoc);
          state.sandboxes.push(sandbox);
          state.last.sandbox = number;
        }, this.context);
        return sandbox;
      } catch (error) {
        await this.vms.remove(sandbox).catch(() => {});
        await rm(sandbox.path, { recursive: true, force: true });
        throw error;
      }
    });
  }

  /**
   * Brings a sandbox's work to its branch in `cwd` (`board/sb-4`): commits what's pending in the sandbox, then fetches
   * the branch, fast-forward only. Git refuses when the branch is checked out in `cwd`. Never touches `cwd`'s worktree.
   * Returns the new commits with their files.
   */
  async pull(id: string): Promise<string> {
    const sandbox = findSandbox(await this.state(), id);
    const { cwd } = this.config;
    await this.commitAll(sandbox);
    const before = (
      await git(cwd, "rev-parse", "--verify", "--quiet", sandbox.branch).catch(() => sandbox.base)
    ).trim();
    // Reads the clone from the host: only git that writes in it runs in the VM.
    await git(cwd, "fetch", sandbox.path, `${sandbox.branch}:${sandbox.branch}`);
    const range = `${before}..${sandbox.branch}`;
    const commits = (await git(cwd, "log", "--format=%h %s", range)).trim();
    if (!commits) return `${sandbox.branch} already has ${id}'s work.`;
    const files = (await git(cwd, "diff", "--name-status", range)).trim();
    return `${sandbox.branch}, new:\n${commits}${files && `\n\nFiles:\n${files}`}`;
  }

  /** Pulls a sandbox's work, pushes its branch to `origin` and opens a pull request for it; returns its URL. */
  async openPr(id: string, title: string, body: string): Promise<string> {
    const sandbox = findSandbox(await this.state(), id);
    const { cwd } = this.config;
    await this.pull(id);
    await git(cwd, "push", "--quiet", "origin", sandbox.branch);
    return (await gh(cwd, "pr", "create", "--head", sandbox.branch, "--title", title, "--body", body)).trim();
  }

  /**
   * Settles a sandbox: stops the sessions working in it, removes its VM and clone, and the sessions from the board.
   * Its branch in `cwd` and its transcripts stay. Refuses work the branch doesn't have, uncommitted or not pulled.
   */
  async deleteSandbox(id: string): Promise<void> {
    await this.serially(async () => {
      const state = await this.state();
      const sandbox = findSandbox(state, id);
      // `--no-optional-locks`: only reads, so it may run on the host.
      const status = await git(sandbox.path, "--no-optional-locks", "status", "--porcelain");
      if (status.trim()) throw new BoardError(`#${number(id)} has uncommitted work. Ask its manager to pull it.`);
      const head = (await git(sandbox.path, "rev-parse", "HEAD")).trim();
      const pulled =
        head === sandbox.base ||
        (await git(this.config.cwd, "merge-base", "--is-ancestor", head, sandbox.branch).then(
          () => true,
          () => false,
        ));
      if (!pulled)
        throw new BoardError(`#${number(id)} has work ${sandbox.branch} doesn't. Ask its manager to pull it.`);
      // Background work too: the deliveries of agents' answers to the manager.
      const sessions = state.sessions.filter((session) => session.sandbox === id);
      for (const session of sessions)
        await (await this.open(session.conversation)).abort(this.context, { background: true });
      await this.vms.remove(sandbox);
      await rm(sandbox.path, { recursive: true, force: true });
      await this.harness.commit(async (tx) => {
        const state = await tx.doc(StateDoc);
        state.sandboxes = state.sandboxes.filter((known) => known.id !== id);
        state.sessions = state.sessions.filter((session) => session.sandbox !== id);
      }, this.context);
    });
  }

  /** Commits everything pending in a sandbox, if anything is; never a conflict its sessions haven't resolved. */
  private async commitAll(sandbox: Sandbox): Promise<void> {
    if (!(await this.vms.git(sandbox, "status", "--porcelain")).trim()) return;
    const conflicts = (await this.vms.git(sandbox, "diff", "--name-only", "--diff-filter=U")).trim().split("\n");
    if (conflicts[0])
      throw new BoardError(`${sandbox.id} has a conflict in ${conflicts.join(", ")}: resolve it first.`);
    await this.vms.git(sandbox, "add", "--all");
    await this.vms.git(sandbox, "commit", "--quiet", "--message", `Work from ${sandbox.id}`);
  }

  // ── pages ──────────────────────────────────────────────────────────────────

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

  /** Creates the page at `path`, or saves `text` as its new version, as `by`: a session id. */
  async writePage(by: string, path: string, text: string): Promise<Page> {
    if (!PAGE_PATH.test(path))
      throw new BoardError(`"${path}" isn't a page path: lowercase letters, digits and dashes, joined by /.`);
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

  /** Deletes a page; the pages under it stay. Its versions stay in storage, unreferenced. */
  async deletePage(path: string): Promise<void> {
    await this.harness.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      findPage(state, path);
      state.pages = state.pages.filter((page) => page.path !== path);
    }, this.context);
  }

  /** The newest version of a page. */
  private async pageText(page: Page): Promise<string> {
    const versions = await (await this.open(page.conversation)).entries({}, 1, undefined, this.context);
    return versions.items.find(PageEntry.is)?.data.text ?? "";
  }

  // ── helpers ────────────────────────────────────────────────────────────────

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

  /** Runs `work` once the work queued before it is done. */
  private serially<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => {});
    return run;
  }
}

/** `3`, `t-3` or `T-3`: `t-3`. */
function taskId(id: string): string {
  return /^\d+$/.test(id) ? `t-${id}` : id.toLowerCase();
}

/** `sb-4`: `4`, as the developer sees it (`#4`). */
function number(id: string): string {
  return id.replace(/^sb-/, "");
}

function managerOf(state: Pick<State, "sessions">, sandbox: string): Session | undefined {
  return state.sessions.find((session) => session.sandbox === sandbox && session.agent === MANAGER);
}

function findTask(state: Pick<State, "tasks">, id: string): Task {
  const task = state.tasks.find((task) => task.id === id);
  if (!task) throw new BoardError(`No task "${id}".`);
  return task;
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
