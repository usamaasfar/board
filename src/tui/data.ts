/** What the views show, picked out of a board snapshot: the items of each section, and pages by path. */
import type { Board, Page, Sandbox, Session, StatusKind } from "../contract/index.ts";
import { SKILLS } from "../pages.ts";
import type { SandboxState } from "./views/sandboxes.ts";

export function tasksOf(board: Board, status: string) {
  return board.tasks.filter((task) => task.status === status);
}

/** Newest activity first. */
export function threadsOf(board: Board, channel: string) {
  return board.threads.filter((thread) => thread.channel === channel).toSorted((a, b) => b.updatedAt - a.updatedAt);
}

export function sessionsOf(board: Board, agent: string) {
  return board.sessions.filter((session) => session.agent === agent);
}

/** What the sandbox views need: whether its VM runs, whether a session in it works, and its sessions. */
export function sandboxState(board: Board, sandbox: Sandbox): SandboxState {
  const sessions = board.sessions.filter((session) => session.sandbox === sandbox.id);
  return {
    running: board.runningSandboxes.includes(sandbox.id),
    busy: sessions.some((session) => board.busy.includes(session.id)),
    sessions,
  };
}

/** What the session list and title need besides the session: whether it runs, and its open tasks. */
export interface SessionState {
  busy: boolean;
  tasks: string[];
}

const CLOSED: ReadonlySet<StatusKind> = new Set(["completed", "canceled"]);

export function sessionState(board: Board, session: Session): SessionState {
  const kinds = new Map(board.statuses.map((status) => [status.name, status.kind]));
  const open = board.tasks.filter((task) => {
    const kind = kinds.get(task.status);
    return task.assignees.includes(session.id) && !(kind && CLOSED.has(kind));
  });
  return { busy: board.busy.includes(session.id), tasks: open.map((task) => task.id) };
}

/** A path in the page tree: the page there, if there is one, and how many pages sit under it at any depth. */
export interface PageNode {
  path: string;
  title: string;
  page?: Page;
  below: number;
}

export function pageNode(pages: Page[], path: string): PageNode {
  const page = pages.find((p) => p.path === path);
  const below = pages.filter((p) => p.path.startsWith(`${path}/`)).length;
  return { path, title: page?.title ?? path.split("/").at(-1) ?? path, page, below };
}

/** The paths one level under `parent`, the top level when undefined; `skills` first at the top. */
export function pagesUnder(pages: Page[], parent?: string): PageNode[] {
  const depth = parent ? parent.split("/").length + 1 : 1;
  const under = parent ? pages.filter((page) => page.path.startsWith(`${parent}/`)) : pages;
  const paths = [...new Set(under.map((page) => page.path.split("/").slice(0, depth).join("/")))].toSorted();
  const ordered = parent ? paths : [...paths.filter((p) => p === SKILLS), ...paths.filter((p) => p !== SKILLS)];
  return ordered.map((path) => pageNode(pages, path));
}

/** The nodes above `path`, from the top: `design`, `design/product` for `design/product/roadmap`. */
export function parentsOf(pages: Page[], path: string): PageNode[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => pageNode(pages, segments.slice(0, i + 1).join("/")));
}
