import type { Board } from "../board/board.ts";
import type { Task } from "../board/tasks.ts";

type Room = Awaited<ReturnType<Board["rooms"]["list"]>>[number];

/** `3m ago`, `2h ago`. */
function ago(time: number): string {
  const seconds = Math.max(0, (Date.now() - time) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

/** `#3  Cold start  (open, idle)` */
export const roomLine = ({ id, title, state, activity }: Room) =>
  `#${id}  ${title}  (${state === "open" ? `open, ${activity}` : state})`;

export const roomLines = (rooms: Room[]) =>
  rooms
    .map((room) => roomLine(room) + room.workers.map((worker) => `\n    ${worker.id}  ${worker.activity}`).join(""))
    .join("\n") || "No rooms.";

export const taskLines = (tasks: Pick<Task, "id" | "status" | "title">[]) =>
  tasks.map(({ id, status, title }) => `${id}  ${status}  ${title}`).join("\n") || "No tasks.";

export const taskCard = ({ id, status, title, description, createdAt, updatedAt }: Task) =>
  `${id}  ${status}  ${title}\n\n${description || "(no description)"}\n\nCreated ${ago(createdAt)}, updated ${ago(updatedAt)}.`;
