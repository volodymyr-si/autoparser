import type { RunReport, SearchConfig, SearchReport } from '../types.js';
import { chatIdFor, formatDigest, hasBotToken, sendTelegram } from './telegram.js';

type Env = Record<string, string | undefined>;
type Send = (messages: string[], env: Env, to: string) => Promise<void>;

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
 * Each recipient gets a digest of only their searches. Run-wide errors and delivery problems
 * (a missing chat id, a friend who never pressed Start) go to the owner, who is sent last.
 */
export async function deliverDigests(
  report: RunReport,
  configs: SearchConfig[],
  opts: { dashboardUrl?: string; env?: Env; send?: Send } = {},
): Promise<void> {
  const env = opts.env ?? process.env;
  const send = opts.send ?? sendTelegram;
  const groups = searchesByRecipient(report, configs);
  const notes: string[] = [];

  for (const [to, searches] of groups) {
    if (to === 'me' || searches.length === 0) continue;
    const names = searches.map((s) => `«${s.search}»`).join(', ');
    if (hasBotToken(env) && !chatIdFor(to, env)) {
      notes.push(`${to}: немає chat_id у секреті TELEGRAM_CHATS, дайджест ${names} не надіслано`);
      continue;
    }
    const messages = formatDigest({ ...report, searches, errors: [] }, { dashboardUrl: opts.dashboardUrl });
    try {
      await send(messages, env, to);
    } catch (e) {
      notes.push(`${to}: не вдалося надіслати дайджест ${names}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const own = groups.get('me')!;
  if (own.length === 0 && report.errors.length === 0 && notes.length === 0) return;
  await send(formatDigest({ ...report, searches: own }, { dashboardUrl: opts.dashboardUrl, notes }), env, 'me');
}
