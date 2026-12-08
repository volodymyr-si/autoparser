import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Opens (creating if needed) the database and applies the schema. Use ':memory:' in tests. */
export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Keep a single committable .db file: no -wal/-shm side files.
  db.exec('PRAGMA journal_mode=DELETE');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  migrate(db);
  return db;
}

/** CREATE TABLE IF NOT EXISTS leaves old tables alone: add columns introduced later. */
function migrate(db: DatabaseSync): void {
  const runCols = (db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
  if (!runCols.includes('outbox')) db.exec('ALTER TABLE runs ADD COLUMN outbox TEXT');
}
