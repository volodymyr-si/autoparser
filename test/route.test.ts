import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db.js';
import { deliver, deliverRun, flushOutbox, planDigests, searchesByRecipient, type Parcel } from '../src/report/route.js';
import { sendTelegram, telegramRetry } from '../src/report/telegram.js';
import type { RunReport, SearchConfig, SearchReport } from '../src/types.js';

const cfg = (name: string, notify: string[]): SearchConfig => ({ name, url: `https://auto.ria.com/uk/search/?${name}`, enabled: true, notify });

function search(name: string): SearchReport {
  return {
    search: name, url: `u-${name}`, ok: true, baseline: false, activeCount: 1,
    newListings: [], reposts: [], priceDrops: [], soldCount: 0, sold: [], outOfFilterCount: 0, backCount: 0,
  };
}

function report(names: string[], errors: string[] = []): RunReport {
  return { runId: 1, startedAt: '2026-12-03T09:00:00Z', finishedAt: '2026-12-03T09:05:00Z', ok: true, requests: 1, searches: names.map(search), errors };
}

const configs = [cfg('Mine', ['me']), cfg('Friends', ['friend']), cfg('Shared', ['me', 'friend'])];
const env = { TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_CHAT_ID: '1', TELEGRAM_CHATS: 'friend:2' };
const text = (p: Parcel | undefined) => p!.messages.join('\n');

function recorder(failFor: (to: string, message: string) => boolean = () => false) {
  const sent: { to: string; message: string }[] = [];
  const send = async (m: string[], _e: unknown, to: string) => {
    if (failFor(to, m[0]!)) throw new Error('HTTP 400: chat not found');
    sent.push({ to, message: m[0]! });
  };
  return { sent, send };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('searchesByRecipient', () => {
  it('groups by notify with the owner first', () => {
    const g = searchesByRecipient(report(['Friends', 'Mine', 'Shared']), configs);
    expect([...g.keys()]).toEqual(['me', 'friend']);
    expect(g.get('me')!.map((s) => s.search)).toEqual(['Mine', 'Shared']);
    expect(g.get('friend')!.map((s) => s.search)).toEqual(['Friends', 'Shared']);
  });
});

describe('planDigests', () => {
  it('each recipient sees only their searches; run errors go to the owner, who is last', () => {
    const [friend, me, ...rest] = planDigests(report(['Mine', 'Friends'], ['boom']), configs, { env });
    expect(rest).toEqual([]);
    expect(friend!.to).toBe('friend');
    expect(text(friend)).toContain('Friends');
    expect(text(friend)).not.toContain('Mine');
    expect(text(friend)).not.toContain('помилок');
    expect(me!.to).toBe('me');
    expect(text(me)).toContain('Mine');
    expect(text(me)).not.toContain('Friends');
    expect(text(me)).toContain('⚠️ 1 помилок');
  });

  it('tells the owner about a recipient without a chat id', () => {
    const parcels = planDigests(report(['Mine', 'Friends']), configs, { env: { ...env, TELEGRAM_CHATS: '' } });
    expect(parcels.map((p) => p.to)).toEqual(['me']);
    expect(text(parcels[0])).toContain('friend: немає chat_id у секреті TELEGRAM_CHATS, дайджест «Friends» не надіслано');
  });

  it('stars the owner\'s liked cars only in the owner\'s digest', () => {
    const r = report(['Shared']);
    r.searches[0]!.newListings = [{ id: 7, url: 'u7', title: 'Camry', brand: null, model: null, year: null, mileageKm: null, city: null, priceUsd: null, daysOnMarket: 1 }];
    const [friend, me] = planDigests(r, configs, { env, liked: new Set([7]) });
    expect(text(friend)).not.toContain('⭐');
    expect(text(me)).toContain('• ⭐ <a href="u7">Camry</a>');
  });

  it('skips the owner when they have nothing to read', () => {
    expect(planDigests(report(['Friends']), configs, { env }).map((p) => p.to)).toEqual(['friend']);
  });
});

describe('deliver', () => {
  it('keeps only unsent messages and tells the owner about a failed friend', async () => {
    const r = recorder((to, m) => to === 'friend' && m === 'f2');
    const left = await deliver([{ to: 'friend', messages: ['f1', 'f2', 'f3'] }, { to: 'me', messages: ['m1'] }], { env, send: r.send });
    expect(left).toEqual([{ to: 'friend', messages: ['f2', 'f3'] }]);
    expect(r.sent.map((s) => `${s.to}:${s.message.split('\n')[0]}`)).toEqual([
      'friend:f1',
      'me:m1',
      'me:⚠️ Не вдалося надіслати дайджест (повторю в наступному запуску):',
    ]);
    expect(r.sent[2]!.message).toContain('friend: HTTP 400: chat not found');
  });
});

describe('outbox', () => {
  it('an undelivered digest is stored on the run and re-sent by the next run', async () => {
    const db = openDb(':memory:');
    const runId = Number(db.prepare("INSERT INTO runs (started_at, ok) VALUES ('2026-12-08T18:00:00Z', 1)").run().lastInsertRowid);
    const outbox = () => (db.prepare('SELECT outbox FROM runs WHERE id = ?').get(runId) as { outbox: string | null }).outbox;

    const down = recorder(() => true);
    const left = await deliverRun(db, runId, [{ to: 'me', messages: ['digest'] }], { env, send: down.send });
    expect(left).toEqual([{ to: 'me', messages: ['digest'] }]);
    expect(JSON.parse(outbox()!)).toEqual(left);

    const up = recorder();
    expect(await flushOutbox(db, { env, send: up.send })).toEqual([]);
    expect(up.sent).toEqual([{ to: 'me', message: 'digest' }]);
    expect(outbox()).toBeNull();
    expect(await flushOutbox(db, { env, send: up.send })).toEqual([]);
    expect(up.sent).toHaveLength(1);
  });

  it('adds the outbox column to a database created before it existed', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { DatabaseSync } = await import('node:sqlite');
    const path = join(mkdtempSync(join(tmpdir(), 'db-')), 'old.db');
    const old = new DatabaseSync(path);
    old.exec('CREATE TABLE runs (id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, ok INTEGER, requests INTEGER, error TEXT)');
    old.close();
    const db = openDb(path);
    expect((db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name)).toContain('outbox');
  });
});

describe('telegram retries', () => {
  it('retries a timed-out request, then succeeds', async () => {
    const saved = { ...telegramRetry };
    telegramRetry.delaysMs = [0, 0, 0];
    let n = 0;
    const fetchMock = vi.fn(async () => {
      if (++n < 3) throw new TypeError('fetch failed', { cause: { code: 'ETIMEDOUT' } });
      return new Response('{"ok":true}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendTelegram(['hi'], env, 'me');
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      Object.assign(telegramRetry, saved);
    }
  });

  it('gives up after the last retry', async () => {
    const saved = { ...telegramRetry };
    telegramRetry.delaysMs = [0];
    const fetchMock = vi.fn(async () => new Response('bad gateway', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(sendTelegram(['hi'], env, 'me')).rejects.toThrow(/HTTP 502/);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      Object.assign(telegramRetry, saved);
    }
  });
});
