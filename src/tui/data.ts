/** What the views show, picked out of a board snapshot: the items of each section, and pages by path. */
import { type PageNode, pageNode, SKILLS } from "../pages.ts";
import type { Board, Page, Room, Session } from "../types.ts";

export function tasksOf(board: Board, status: string) {
  return board.tasks.filter((task) => task.status === status);
}

/** A room's manager, as the TUI shows it among sessions: `manager-3`. */
export const managerOf = (room: Room) => `manager-${room.id}`;

/** Whether the room's manager or one of its sessions works now. */
function roomBusy(board: Board, room: Room): boolean {
  return (
    board.busy.includes(managerOf(room)) ||
    board.sessions.some((session) => session.room === room.id && board.busy.includes(session.id))
  );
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

/** The nodes above `path`, from the top: `design`, `design/product` for `design/product/roadmap`. */
export function parentsOf(pages: Page[], path: string): PageNode[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => pageNode(pages, segments.slice(0, i + 1).join("/")));
}

/** Whether `path` is the skills page or a skill. */
export const isSkill = (path: string) => path === SKILLS || path.startsWith(`${SKILLS}/`);
