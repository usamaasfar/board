import { Database } from "bun:sqlite";

/**
 * The schema of `board.sqlite`, in order: the database remembers how many have run (`PRAGMA user_version`) and runs
 * the rest when it opens. Change the schema by adding to the end; never edit one that has shipped.
 */
const MIGRATIONS = [
  `
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pages (
    path TEXT PRIMARY KEY NOT NULL,
    content TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
];

export function openDatabase(path: string): Database {
  const db = new Database(path, { strict: true });
  try {
    db.run(`
      PRAGMA busy_timeout = 1000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
    `);
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: Database): void {
  const applied = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (applied > MIGRATIONS.length)
    throw new Error("This Board's data is from a newer version of board. Update board to open it.");
  db.transaction(() => {
    for (const [index, sql] of MIGRATIONS.entries()) {
      if (index < applied) continue;
      db.run(sql);
      db.run(`PRAGMA user_version = ${index + 1}`);
    }
  })();
}
