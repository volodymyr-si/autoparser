import { existsSync, readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The owner's own marks on cars, kept in marks.json at the repo root and edited from the dashboard
 * (it commits the file through the GitHub API). Keyed by AutoRia listing id.
 */
export type MarkKind = 'like' | 'strike';
export interface Mark {
  mark?: MarkKind;
  note?: string;
  /** ISO time of the last edit; with reposts the most recent edit of the vehicle wins. */
  at?: string;
}
export type Marks = Record<string, Mark>;

export const MAX_NOTE_LEN = 500;

/** Keeps only well-formed entries, so a hand edit gone wrong cannot break a run. */
export function parseMarks(text: string): Marks {
  const raw = JSON.parse(text) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('marks.json: expected an object keyed by listing id');
  const out: Marks = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d+$/.test(id) || !v || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    const m: Mark = {};
    if (e.mark === 'like' || e.mark === 'strike') m.mark = e.mark;
    if (typeof e.note === 'string' && e.note.trim()) m.note = e.note.trim().slice(0, MAX_NOTE_LEN);
    if (typeof e.at === 'string') m.at = e.at;
    if (m.mark || m.note) out[id] = m;
  }
  return out;
}

export function loadMarks(path = 'marks.json'): Marks {
  return existsSync(path) ? parseMarks(readFileSync(path, 'utf8')) : {};
}

/**
 * Listing id -> all listing ids of the same vehicle, so a repost keeps the mark given to its
 * earlier ad.
 */
export function vehicleSiblings(db: DatabaseSync): Map<number, number[]> {
  const byVehicle = new Map<number, number[]>();
  for (const r of db.prepare('SELECT id, vehicle_id FROM listings ORDER BY id').all() as { id: number; vehicle_id: number }[]) {
    const a = byVehicle.get(r.vehicle_id) ?? [];
    a.push(r.id);
    byVehicle.set(r.vehicle_id, a);
  }
  const out = new Map<number, number[]>();
  for (const ids of byVehicle.values()) for (const id of ids) out.set(id, ids);
  return out;
}

/** The mark that applies to a listing: the most recently edited one among its vehicle's listings. */
export function effectiveMark(marks: Marks, ids: number[]): Mark | undefined {
  let best: Mark | undefined;
  for (const id of ids) {
    const m = marks[id];
    if (m && (!best || (m.at ?? '') > (best.at ?? ''))) best = m;
  }
  return best;
}

/** Listing ids (any ad of the vehicle) the owner liked. */
export function likedIds(db: DatabaseSync, marks: Marks): Set<number> {
  const out = new Set<number>();
  for (const [id, ids] of vehicleSiblings(db)) if (effectiveMark(marks, ids)?.mark === 'like') out.add(id);
  return out;
}
