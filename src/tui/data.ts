/** What the views show, picked out of a board snapshot: the items of each section, and pages by path. */
import { type PageNode, pageNode, SKILLS } from "../pages.ts";
import type { Board, Page, Room, Session, StatusKind } from "../types.ts";

export function tasksOf(board: Board, status: string) {
  return board.tasks.filter((task) => task.status === status);
}

/** A room's manager, as the TUI shows it among sessions: `manager-3`. */
export const managerOf = (room: Room) => `manager-${room.id}`;

/** A room's manager as a session of the agent `manager`. */
export const managerSession = (room: Room): Session => ({
  id: managerOf(room),
  agent: "manager",
  room: room.id,
  conversation: room.conversation,
  startedAt: room.createdAt,
});

/** Rooms with someone at work in them, newest first: their manager or a session. */
export function activeRooms(board: Board): Room[] {
  return board.rooms.filter((room) => roomBusy(board, room)).toReversed();
}

/** Every room, newest activity first. */
export function roomsOf(board: Board): Room[] {
  return board.rooms.toSorted((a, b) => b.activeAt - a.activeAt);
}

/** Whether the room's manager or one of its sessions works now. */
export function roomBusy(board: Board, room: Room): boolean {
  return (
    board.busy.includes(managerOf(room)) ||
    board.sessions.some((session) => session.room === room.id && board.busy.includes(session.id))
  );
}

/** An agent's sessions; the manager's are the rooms' managers, newest first. */
export function sessionsOf(board: Board, agent: string): Session[] {
  if (agent === "manager") return board.rooms.toReversed().map(managerSession);
  return board.sessions.filter((session) => session.agent === agent);
}

/** What the sandbox views need besides the sandbox: whether its VM runs, whether a session in it works, and its sessions. */
export interface SandboxState {
  running: boolean;
  busy: boolean;
  sessions: Session[];
}

export function sandboxState(board: Board, room: Room): SandboxState {
  const sessions = board.sessions.filter((session) => session.room === room.id);
  return {
    running: board.runningSandboxes.includes(`room-${room.id}`),
    busy: roomBusy(board, room),
    sessions,
  };
}

/** What the session list and title need besides the session: whether it runs, and its room's open tasks. */
export interface SessionState {
  busy: boolean;
  tasks: string[];
}

const CLOSED: ReadonlySet<StatusKind> = new Set(["completed", "canceled"]);

/** A task's room's open tasks, for one of its sessions. */
function openTasks(board: Board, room: number): string[] {
  const kinds = new Map(board.statuses.map((status) => [status.name, status.kind]));
  return board.tasks
    .filter((task) => {
      const kind = kinds.get(task.status);
      return task.room === room && !(kind && CLOSED.has(kind));
    })
    .map((task) => task.id);
}

export function sessionState(board: Board, session: Session): SessionState {
  return { busy: board.busy.includes(session.id), tasks: openTasks(board, session.room) };
}

/** The nodes above `path`, from the top: `design`, `design/product` for `design/product/roadmap`. */
export function parentsOf(pages: Page[], path: string): PageNode[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => pageNode(pages, segments.slice(0, i + 1).join("/")));
}

/** Whether `path` is the skills page or a skill. */
export const isSkill = (path: string) => path === SKILLS || path.startsWith(`${SKILLS}/`);
