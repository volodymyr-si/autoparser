import { describe, expect, it } from 'vitest';
import { deliverDigests, searchesByRecipient } from '../src/report/route.js';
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

function recorder() {
  const sent: { to: string; text: string }[] = [];
  return { sent, send: async (m: string[], _e: unknown, to: string) => void sent.push({ to, text: m.join('\n') }) };
}

describe('searchesByRecipient', () => {
  it('groups by notify with the owner first', () => {
    const g = searchesByRecipient(report(['Friends', 'Mine', 'Shared']), configs);
    expect([...g.keys()]).toEqual(['me', 'friend']);
    expect(g.get('me')!.map((s) => s.search)).toEqual(['Mine', 'Shared']);
    expect(g.get('friend')!.map((s) => s.search)).toEqual(['Friends', 'Shared']);
  });
});

describe('deliverDigests', () => {
  it('each recipient sees only their searches; run errors go to the owner only', async () => {
    const r = recorder();
    await deliverDigests(report(['Mine', 'Friends'], ['boom']), configs, { env, send: r.send });
    expect(r.sent.map((s) => s.to)).toEqual(['friend', 'me']);
    const [friend, me] = r.sent;
    expect(friend!.text).toContain('Friends');
    expect(friend!.text).not.toContain('Mine');
    expect(friend!.text).not.toContain('помилок');
    expect(me!.text).toContain('Mine');
    expect(me!.text).not.toContain('Friends');
    expect(me!.text).toContain('⚠️ 1 помилок');
  });

  it('tells the owner when a recipient has no chat id or the send fails', async () => {
    const r = recorder();
    await deliverDigests(report(['Mine', 'Friends']), configs, { env: { ...env, TELEGRAM_CHATS: '' }, send: r.send });
    expect(r.sent.map((s) => s.to)).toEqual(['me']);
    expect(r.sent[0]!.text).toContain('friend: немає chat_id у секреті TELEGRAM_CHATS, дайджест «Friends» не надіслано');

    const failing = recorder();
    await deliverDigests(report(['Mine', 'Friends']), configs, {
      env,
      send: async (m, e, to) => {
        if (to === 'friend') throw new Error('HTTP 400: chat not found');
        await failing.send(m, e, to);
      },
    });
    expect(failing.sent[0]!.text).toContain('friend: не вдалося надіслати дайджест «Friends»: HTTP 400: chat not found');
  });

  it('skips the owner when they have nothing to read', async () => {
    const r = recorder();
    await deliverDigests(report(['Friends']), configs, { env, send: r.send });
    expect(r.sent.map((s) => s.to)).toEqual(['friend']);
  });
});
