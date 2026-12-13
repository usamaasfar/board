/** What the views show, picked out of a board snapshot: the items of each section, and pages by path. */
import { type PageNode, pageNode, SKILLS } from "../pages.ts";
import type { Board, Page, Room } from "../types.ts";

export function tasksOf(board: Board, status: string) {
  return board.tasks.filter((task) => task.status === status);
}

/** A room's manager, as the TUI shows it among sessions: `manager-3`. */
export const managerOf = (room: Room) => `manager-${room.id}`;

/** The nodes above `path`, from the top: `design`, `design/product` for `design/product/roadmap`. */
export function parentsOf(pages: Page[], path: string): PageNode[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => pageNode(pages, segments.slice(0, i + 1).join("/")));
}

/** Whether `path` is the skills page or a skill. */
export const isSkill = (path: string) => path === SKILLS || path.startsWith(`${SKILLS}/`);
