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

/** `#3  Cold start  (open, idle)  sandbox idle`, or the sandbox's failure with its error. */
export const roomLine = ({ id, title, state, activity, sandbox, sandboxError }: Room) => {
  const status = state === "open" ? `open, ${activity}` : state;
  const failure = sandboxError?.replace(/\s+/g, " ").trim();
  const note = sandbox === "failed" ? `  sandbox failed${failure ? `: ${failure}` : ""}` : `  sandbox ${sandbox}`;
  return `#${id}  ${title}  (${status})${note}`;
};

export const roomLines = (rooms: Room[]) =>
  rooms
    .map((room) => roomLine(room) + room.workers.map((worker) => `\n    ${worker.id}  ${worker.activity}`).join(""))
    .join("\n") || "No rooms.";

export const taskLines = (tasks: Pick<Task, "id" | "status" | "title">[]) =>
  tasks.map(({ id, status, title }) => `${id}  ${status}  ${title}`).join("\n") || "No tasks.";

export const taskCard = ({ id, status, title, description, createdAt, updatedAt }: Task) =>
  `${id}  ${status}  ${title}\n\n${description || "(no description)"}\n\nCreated ${ago(createdAt)}, updated ${ago(updatedAt)}.`;

/** The VM's last report, against the room's base. */
export function sandboxDiff(room: number, base: string, at: number, diff: import("../shared/sandbox.ts").Diff): string {
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000));
  const age = seconds < 60 ? `${seconds}s ago` : ago(at);
  const header = `#${room} · base ${base.slice(0, 7)} · reported ${age}`;
  if (!diff.files.length) return `${header}\nNo changes.`;
  const paths = diff.files.map((file) =>
    file.path.trim() !== file.path || file.path.includes('"') || [...file.path].some((char) => char.charCodeAt(0) < 32)
      ? JSON.stringify(file.path)
      : file.path,
  );
  const width = paths.reduce((max, path) => Math.max(max, path.length), 0);
  const lines = diff.files.map(
    (file, i) => `  ${file.status} ${(paths[i] ?? "").padEnd(width)}    +${file.added} −${file.removed}`,
  );
  return `${header}\nChanges  +${diff.added} −${diff.removed}\n${lines.join("\n")}`;
}
