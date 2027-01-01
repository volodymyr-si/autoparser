import { loadSearches } from './config.js';
import { openDb } from './db.js';
import { createAutoRiaSource } from './source/autoria.js';
import { runTracker } from './tracker.js';
import { ranSuccessfullyToday } from './schedule.js';
import { formatFailure, sendTelegram } from './report/telegram.js';
import { deliverRun, flushOutbox, planDigests } from './report/route.js';
import { likedIds, loadMarks, type Marks } from './marks.js';

const DB_PATH = process.env.DB_PATH ?? 'data/autoria.db';
const CONFIG_PATH = process.env.SEARCHES_PATH ?? 'searches.yaml';
const MARKS_PATH = process.env.MARKS_PATH ?? 'marks.json';

function actionsRunUrl(): string | undefined {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  if (!GITHUB_SERVER_URL || !GITHUB_REPOSITORY || !GITHUB_RUN_ID) return undefined;
  return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
}

function dashboardUrl(): string | undefined {
  if (process.env.DASHBOARD_URL) return process.env.DASHBOARD_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return undefined;
  const [owner, name] = repo.split('/');
  return `https://${owner}.github.io/${name}/`;
}

/** Fetches only the first search to check that the site answers us (e.g. from CI IPs). */
async function probe(): Promise<void> {
  const [search] = loadSearches(CONFIG_PATH).filter((s) => s.enabled);
  if (!search) throw new Error('No enabled searches to probe');
  const source = createAutoRiaSource();
  const result = await source.search(search.url);
  console.log(`probe ok: "${search.name}" total=${result.total} parsed=${result.listings.length} requests=${source.requestCount}`);
  console.log(result.listings.slice(0, 3));
}

/** A broken marks.json only costs the stars in the digest, not the run. */
function readMarks(): Marks {
  try {
    return loadMarks(MARKS_PATH);
  } catch (e) {
    console.log(`::warning::${MARKS_PATH}: ${e instanceof Error ? e.message : String(e)}`);
    return {};
  }
}

async function track(): Promise<boolean> {
  const searches = loadSearches(CONFIG_PATH);
  const db = openDb(DB_PATH);
  try {
    // Digests an earlier run could not deliver go out first, even when this run then skips.
    const stuck = await flushOutbox(db);
    // Scheduled runs fire several times a day because GitHub delays or drops them; only the first one works.
    if (process.argv.includes('--once-a-day') && ranSuccessfullyToday(db, new Date().toISOString())) {
      console.log('already ran successfully today (Kyiv time): skipping');
      return stuck.length === 0;
    }
    const report = await runTracker(db, createAutoRiaSource(), searches, new Date().toISOString());
    const liked = likedIds(db, readMarks());
    const left = await deliverRun(db, report.runId, planDigests(report, searches, { dashboardUrl: dashboardUrl(), liked }));
    console.log(`run #${report.runId}: ok=${report.ok} requests=${report.requests}`);
    for (const e of report.errors) console.log(`::warning::${e}`);
    for (const s of report.searches.filter((s) => !s.ok)) console.log(`::warning::${s.search}: ${s.error}`);
    // Undelivered digests stay in the outbox; a red job makes that visible.
    if (left.length > 0 || stuck.length > 0) return false;
    return report.searches.length === 0 || report.searches.some((search) => search.ok);
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--probe')) return probe();
  try {
    // Partial failures are reported in the digest. Fail the job if every enabled search failed
    // or a digest could not be delivered.
    if (!(await track())) process.exitCode = 1;
  } catch (err) {
    console.error(err);
    await sendTelegram([formatFailure(err, actionsRunUrl())]).catch((e) => console.error('telegram failed:', e));
    process.exitCode = 1;
  }
}

await main();
