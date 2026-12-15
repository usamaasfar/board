import { Database } from "bun:sqlite";

export function openDatabase(path: string): Database {
  const db = new Database(path, { strict: true });
  try {
    db.run(`
      PRAGMA busy_timeout = 1000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
