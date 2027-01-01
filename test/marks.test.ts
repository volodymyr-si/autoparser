import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { effectiveMark, likedIds, parseMarks, vehicleSiblings } from '../src/marks.js';
import { exportData } from '../src/dashboard/build.js';

const schema = readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8');

function db() {
  const d = new DatabaseSync(':memory:');
  d.exec(schema);
  d.exec(`
  INSERT INTO vehicles(id,first_seen_at) VALUES (1,'2026-10-01T00:00:00Z'),(2,'2026-10-02T00:00:00Z');
  INSERT INTO listings(id,vehicle_id,url,title,status,first_seen_at,last_seen_at) VALUES
   (10,1,'u10','Camry (old ad)','relisted','2026-10-01T00:00:00Z','2026-10-05T00:00:00Z'),
   (11,1,'u11','Camry (repost)','active','2026-10-06T00:00:00Z','2026-10-25T00:00:00Z'),
   (20,2,'u20','Rav4','active','2026-10-02T00:00:00Z','2026-10-25T00:00:00Z');
  `);
  return d;
}

describe('parseMarks', () => {
  it('keeps valid entries, trims notes and drops junk', () => {
    const m = parseMarks(JSON.stringify({
      '10': { mark: 'like', note: '  гарний стан ', at: '2026-10-01T00:00:00Z' },
      '11': { mark: 'meh' },
      '12': { note: '   ' },
      abc: { mark: 'like' },
      '13': { mark: 'strike', note: 'x'.repeat(600) },
    }));
    expect(Object.keys(m)).toEqual(['10', '13']);
    expect(m['10']).toEqual({ mark: 'like', note: 'гарний стан', at: '2026-10-01T00:00:00Z' });
    expect(m['13']!.note).toHaveLength(500);
  });
  it('rejects a file that is not an object', () => {
    expect(() => parseMarks('[]')).toThrow(/object/);
  });
});

describe('marks follow the vehicle', () => {
  it('a repost keeps the mark of the earlier ad; the latest edit wins', () => {
    const d = db();
    const sib = vehicleSiblings(d);
    expect(sib.get(11)).toEqual([10, 11]);
    expect(effectiveMark({ '10': { mark: 'like', at: '1' } }, sib.get(11)!)?.mark).toBe('like');
    expect(effectiveMark({ '10': { mark: 'like', at: '1' }, '11': { mark: 'strike', at: '2' } }, sib.get(11)!)?.mark).toBe('strike');
    expect([...likedIds(d, { '10': { mark: 'like' } })].sort()).toEqual([10, 11]);
  });
  it('dashboard data carries ad ids, repo and the marks snapshot', () => {
    const marks = { '10': { mark: 'like' as const } };
    const data = exportData(db(), '2026-10-25T09:00:00Z', { repo: 'o/r', marks });
    expect(data.repo).toBe('o/r');
    expect(data.marks).toEqual(marks);
    expect(data.active.find((l) => l.id === 11)!.adIds).toEqual([10, 11]);
    expect(data.active.find((l) => l.id === 20)!.adIds).toEqual([20]);
  });
});
