/** What the views show, picked out of a board snapshot: the items of each section, and pages by path. */
import type { Board, Page, Sandbox, Session, StatusKind } from "../contract/index.ts";
import { type PageNode, pageNode, SKILLS } from "../pages.ts";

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

/** A template's sandboxes, running first, then stopped, each newest first. */
export function sandboxesOf(board: Board, template: string) {
  const running = (sandbox: Sandbox) => board.runningSandboxes.includes(sandbox.id);
  return board.sandboxes
    .filter((sandbox) => sandbox.template === template)
    .toSorted((a, b) => Number(running(b)) - Number(running(a)) || b.createdAt - a.createdAt);
}

/** What the sandbox views need besides the sandbox: whether its VM runs, whether a session in it works, and its sessions. */
export interface SandboxState {
  running: boolean;
  busy: boolean;
  sessions: Session[];
}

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

/** The nodes above `path`, from the top: `design`, `design/product` for `design/product/roadmap`. */
export function parentsOf(pages: Page[], path: string): PageNode[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => pageNode(pages, segments.slice(0, i + 1).join("/")));
}

/** Whether `path` is the skills page or a skill. */
export const isSkill = (path: string) => path === SKILLS || path.startsWith(`${SKILLS}/`);
