import type { DatabaseSync } from 'node:sqlite';

const kyivDate = (iso: string): string => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });

/** True if a fully successful run already happened on the same Kyiv calendar day as `now`. */
export function ranSuccessfullyToday(db: DatabaseSync, now: string): boolean {
  const rows = db.prepare('SELECT started_at FROM runs WHERE ok = 1 ORDER BY id DESC LIMIT 5').all() as { started_at: string }[];
  return rows.some((r) => kyivDate(r.started_at) === kyivDate(now));
}
