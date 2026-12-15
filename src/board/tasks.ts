import type { Database } from "bun:sqlite";
import { Changes } from "./changes.ts";

export type Task = {
  id: string;
  title: string;
  description: string;
  status: string;
  createdAt: number;
  updatedAt: number;
};

export type TaskChange = Partial<Pick<Task, "title" | "description" | "status">>;

const fields = "'t-' || id AS id, title, description, status, created_at AS createdAt, updated_at AS updatedAt";

export class Tasks {
  readonly changes = new Changes();

  /** `statuses` is read at each use, so a reload changes what is accepted. */
  constructor(
    private readonly db: Database,
    private readonly statuses: () => readonly { name: string }[],
  ) {
    db.run(`
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
  }

  private check(status: string): void {
    const names = this.statuses().map(({ name }) => name);
    if (!names.includes(status)) throw new Error(`No status "${status}". Statuses: ${names.join(", ")}.`);
  }

  /** The status new tasks start in. */
  firstStatus(): string {
    const first = this.statuses()[0];
    if (!first) throw new Error("board.yaml has no statuses.");
    return first.name;
  }

  list(status?: string): Task[] {
    if (status !== undefined) this.check(status);
    return this.db
      .query<Task, [string | null]>(`SELECT ${fields} FROM tasks WHERE (?1 IS NULL OR status = ?1) ORDER BY id`)
      .all(status ?? null);
  }

  search(query: string): Task[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const tasks = this.list();
    if (words.length === 0) return tasks;

    return tasks.filter((task) => {
      const haystack = `${task.id}\n${task.title}\n${task.description}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }

  read(id: string): Task {
    const task = this.db.query<Task, [string]>(`SELECT ${fields} FROM tasks WHERE id = ?`).get(taskNumber(id));
    if (!task) throw new Error(`No task "${id}".`);
    return task;
  }

  create(title: string, status: string, description = ""): Task {
    this.check(status);
    const task = this.db
      .query<Task, [string, string, string, number]>(
        `INSERT INTO tasks (title, description, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?4) RETURNING ${fields}`,
      )
      .get(title, description, status, Date.now());
    if (!task) throw new Error("Task insert returned no row.");
    this.changes.notify();
    return task;
  }

  update(id: string, change: TaskChange): Task {
    if (change.status !== undefined) this.check(change.status);
    const task = this.db
      .query<Task, [string | null, string | null, string | null, number, string]>(
        `UPDATE tasks SET title = COALESCE(?, title), description = COALESCE(?, description),
         status = COALESCE(?, status), updated_at = ? WHERE id = ? RETURNING ${fields}`,
      )
      .get(change.title ?? null, change.description ?? null, change.status ?? null, Date.now(), taskNumber(id));
    if (!task) throw new Error(`No task "${id}".`);
    this.changes.notify();
    return task;
  }

  delete(id: string): Task {
    const task = this.db
      .query<Task, [string]>(`DELETE FROM tasks WHERE id = ? RETURNING ${fields}`)
      .get(taskNumber(id));
    if (!task) throw new Error(`No task "${id}".`);
    this.changes.notify();
    return task;
  }
}

function taskNumber(id: string): string {
  return /^(?:t-)?([1-9]\d*)$/i.exec(id)?.[1] ?? "";
}
