import type { DatabaseSync } from 'node:sqlite';
import type { RunReport, SearchConfig, SearchReport } from '../types.js';
import { chatIdFor, escapeHtml, formatDigest, hasBotToken, sendTelegram } from './telegram.js';

type Env = Record<string, string | undefined>;
type Send = (messages: string[], env: Env, to: string) => Promise<void>;

/** Messages for one recipient. */
export interface Parcel {
  to: string;
  messages: string[];
}

/** Searches of the report grouped by recipient, in config order; the owner ("me") comes first. */
export function searchesByRecipient(report: RunReport, configs: SearchConfig[]): Map<string, SearchReport[]> {
  const byName = new Map(configs.map((c) => [c.name, c]));
  const out = new Map<string, SearchReport[]>([['me', []]]);
  for (const s of report.searches) {
    for (const to of byName.get(s.search)?.notify ?? ['me']) {
      if (!out.has(to)) out.set(to, []);
      out.get(to)!.push(s);
    }
  }
  return out;
}

/**
 * Each recipient gets a digest of only their searches. Run-wide errors and recipients without
 * a chat id are reported to the owner, whose parcel comes last. Only the owner's digest stars
 * the cars they liked.
 */
export function planDigests(
  report: RunReport,
  configs: SearchConfig[],
  opts: { dashboardUrl?: string; env?: Env; liked?: Set<number> } = {},
): Parcel[] {
  const env = opts.env ?? process.env;
  const groups = searchesByRecipient(report, configs);
  const parcels: Parcel[] = [];
  const notes: string[] = [];

  for (const [to, searches] of groups) {
    if (to === 'me' || searches.length === 0) continue;
    if (hasBotToken(env) && !chatIdFor(to, env)) {
      const names = searches.map((s) => `«${s.search}»`).join(', ');
      notes.push(`${to}: немає chat_id у секреті TELEGRAM_CHATS, дайджест ${names} не надіслано`);
      continue;
    }
    parcels.push({ to, messages: formatDigest({ ...report, searches, errors: [] }, { dashboardUrl: opts.dashboardUrl }) });
  }

  const own = groups.get('me')!;
  if (own.length > 0 || report.errors.length > 0 || notes.length > 0) {
    parcels.push({ to: 'me', messages: formatDigest({ ...report, searches: own }, { dashboardUrl: opts.dashboardUrl, notes, liked: opts.liked }) });
  }
  return parcels;
}

/**
 * Sends message by message and returns what is still undelivered, so a retry never repeats a
 * message that already went out. One recipient failing does not stop the others; the owner is
 * told (best effort) when someone else's digest could not be delivered.
 */
export async function deliver(parcels: Parcel[], opts: { env?: Env; send?: Send } = {}): Promise<Parcel[]> {
  const env = opts.env ?? process.env;
  const send = opts.send ?? sendTelegram;
  const left: Parcel[] = [];
  const failed: string[] = [];
  for (const { to, messages } of parcels) {
    let sent = 0;
    try {
      for (const message of messages) {
        await send([message], env, to);
        sent++;
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      console.log(`::warning::Telegram to ${to}: ${reason}`);
      left.push({ to, messages: messages.slice(sent) });
      if (to !== 'me') failed.push(`${to}: ${reason}`);
    }
  }
  if (failed.length > 0 && !left.some((p) => p.to === 'me')) {
    const note = `⚠️ Не вдалося надіслати дайджест (повторю в наступному запуску):\n${escapeHtml(failed.join('\n'))}`;
    await send([note], env, 'me').catch(() => {});
  }
  return left;
}

/** Stores the run's parcels, sends them and keeps whatever did not go out for the next run. */
export async function deliverRun(db: DatabaseSync, runId: number, parcels: Parcel[], opts: { env?: Env; send?: Send } = {}): Promise<Parcel[]> {
  const save = (p: Parcel[]) =>
    db.prepare('UPDATE runs SET outbox = ? WHERE id = ?').run(p.length > 0 ? JSON.stringify(p) : null, runId);
  save(parcels);
  const left = await deliver(parcels, opts);
  save(left);
  return left;
}

/** Re-sends digests that earlier runs could not deliver (e.g. Telegram timed out). Returns what is still stuck. */
export async function flushOutbox(db: DatabaseSync, opts: { env?: Env; send?: Send } = {}): Promise<Parcel[]> {
  const rows = db.prepare('SELECT id, outbox FROM runs WHERE outbox IS NOT NULL ORDER BY id').all() as { id: number; outbox: string }[];
  const stuck: Parcel[] = [];
  for (const row of rows) {
    stuck.push(...(await deliverRun(db, row.id, JSON.parse(row.outbox) as Parcel[], opts)));
  }
  return stuck;
}
