import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Session } from "@earendil-works/pi-durable";
import type { Status, StatusKind, Task } from "../shared/tasks.ts";
import { BoardError, copy, readState, type State, StateDoc } from "./state.ts";

const context = BACKGROUND_CONTEXT;

/** Kinds of status whose tasks are settled: nothing more is owed on them. */
const SETTLED: StatusKind[] = ["completed", "canceled"];

/**
 * The coding agent's commitments, in the Board's state: ids that are never reused, and the statuses `board.yaml` has
 * now. Only the coding agent changes them; managers and workers read them. Tasks know nothing of rooms.
 */
export class Tasks {
  constructor(
    private readonly session: Session,
    /** In order; new tasks start in the first. */
    readonly statuses: () => Status[],
  ) {}

  async list(status?: string): Promise<readonly Task[]> {
    if (status !== undefined) this.check(status);
    const { tasks } = await readState(this.session);
    return status === undefined ? tasks : tasks.filter((task) => task.status === status);
  }

  /** The tasks still owed: in a status that isn't completed or canceled. */
  async outstanding(): Promise<readonly Task[]> {
    const settled = new Set(this.statuses().flatMap((s) => (SETTLED.includes(s.kind) ? [s.name] : [])));
    return (await this.list()).filter((task) => !settled.has(task.status));
  }

  async read(id: string): Promise<Task> {
    return find(await readState(this.session), id);
  }

  async create(title: string, description = ""): Promise<Task> {
    const status = this.statuses()[0]?.name ?? "todo";
    return this.session.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const now = Date.now();
      const task = { id: `t-${++state.last.task}`, title, description, status, createdAt: now, updatedAt: now };
      state.tasks.push(task);
      return task;
    }, context);
  }

  async update(id: string, change: Partial<Pick<Task, "title" | "description" | "status">>): Promise<Task> {
    if (change.status !== undefined) this.check(change.status);
    return this.session.commit(async (tx) => {
      const task = find(await tx.doc(StateDoc), id);
      Object.assign(task, change, { updatedAt: Date.now() });
      return copy(task);
    }, context);
  }

  async delete(id: string): Promise<Task> {
    return this.session.commit(async (tx) => {
      const state = await tx.doc(StateDoc);
      const task = copy(find(state, id));
      state.tasks = state.tasks.filter((known) => known.id !== task.id);
      return task;
    }, context);
  }

  private check(status: string): void {
    const names = this.statuses().map((s) => s.name);
    if (!names.includes(status)) throw new BoardError(`No status "${status}". Statuses: ${names.join(", ")}.`);
  }
}

/** A task by its id: `t-3`, `T-3` or `3`. */
function find(state: Pick<State, "tasks">, id: string): Task {
  const key = /^\d+$/.test(id) ? `t-${id}` : id.toLowerCase();
  const task = state.tasks.find((task) => task.id === key);
  if (!task) throw new BoardError(`No task "${id}".`);
  return task;
}
