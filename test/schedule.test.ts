import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { ranSuccessfullyToday } from '../src/schedule.js';

const schema = readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8');

function db(runs: [string, number | null][]) {
  const d = new DatabaseSync(':memory:');
  d.exec(schema);
  for (const [at, ok] of runs) d.prepare('INSERT INTO runs (started_at, ok) VALUES (?, ?)').run(at, ok);
  return d;
}

describe('ranSuccessfullyToday', () => {
  it('counts only ok runs on the same Kyiv day', () => {
    expect(ranSuccessfullyToday(db([['2026-12-08T09:00:00Z', 1]]), '2026-12-08T20:00:00Z')).toBe(true);
    expect(ranSuccessfullyToday(db([['2026-12-08T09:00:00Z', 0]]), '2026-12-08T20:00:00Z')).toBe(false);
    expect(ranSuccessfullyToday(db([['2026-12-07T09:00:00Z', 1]]), '2026-12-08T09:00:00Z')).toBe(false);
    expect(ranSuccessfullyToday(db([]), '2026-12-08T09:00:00Z')).toBe(false);
  });

  it('uses the Kyiv date, not UTC', () => {
    // 22:30 UTC on 07.12 is already 08.12 in Kyiv (UTC+2 in winter).
    expect(ranSuccessfullyToday(db([['2026-12-07T22:30:00Z', 1]]), '2026-12-08T09:00:00Z')).toBe(true);
    expect(ranSuccessfullyToday(db([['2026-12-07T21:30:00Z', 1]]), '2026-12-08T09:00:00Z')).toBe(false);
  });
});
