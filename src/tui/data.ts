/** What the views show, picked out of a board snapshot: the items of each section, and pages by path. */
import type { Board, Page, Session, StatusKind } from "../contract/index.ts";
import { type PageNode, pageNode, SKILLS } from "../pages.ts";

export function tasksOf(board: Board, status: string) {
  return board.tasks.filter((task) => task.status === status);
}

/** An agent's sessions, each in one of your sessions; ones from before sandboxes had none and aren't shown. */
export function sessionsOf(board: Board, agent: string) {
  return board.sessions.filter((session) => session.agent === agent && session.sandbox);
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
