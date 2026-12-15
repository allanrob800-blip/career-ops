#!/usr/bin/env node
// Read-only CLI: which evaluated offers the Expert CV et lettre prepares today, and which dossiers await their letter.
//   node extensions/agents/select-for-prep.mjs [--max 3]   → {"candidates":[…],"skipped":[…]}
//   node extensions/agents/select-for-prep.mjs --session   → same shape: the Cap session's work, with no daily cap
//   node extensions/agents/select-for-prep.mjs --letters   → {"letters":[num…]}
// Status and score come from the tracker, legitimacy from each report's `**Legitimacy:** {tier}` line, dossier
// states from data/dossiers.json. Never writes to disk.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, resolveTrackerPath } from '../../path-resolver.mjs';
import { resolveColumns, parseTrackerRow, extractTrackerReportNumbers, parseScore } from '../../tracker-parse.mjs';
import { trackerStatusByNum } from '../../stats.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { summarizeReport } from '../dashboard/lib/report-summary.mjs';
import { readDossiers } from './lib/dossiers.mjs';
import { readPrepRequests } from './lib/prep-requests.mjs';
import { readCapOffres, effectiveVerdict } from './lib/cap-offres.mjs';
import { isAggregatorUrl, postingKey } from '../../url-key.mjs';

export const MIN_SCORE = 4.0;
export const DEFAULT_MAX = 3;
const TIERS = ['High Confidence', 'Proceed with Caution', 'Suspicious'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSuspicious = (tier) => typeof tier === 'string' && /suspicious/i.test(tier);
const httpsOrNull = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// An aggregator listing: not a real opening until the employer confirms it (AGENTS.md "Aggregator Listings").
const isUnconfirmed = (row) => typeof row.url === 'string' && isAggregatorUrl(row.url);
const parisDayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Europe/Paris calendar day (YYYY-MM-DD) of a Date. */
export const parisDay = (d) => parisDayFmt.format(d);

// Dossiers whose prepared_at falls on the Paris day `today`: they already used part of today's cap. Those prepared
// on demand by the session (origin 'cap-session') do not count.
function preparedOn(dossiers, today) {
  let n = 0;
  for (const d of Object.values(dossiers)) {
    if (isObj(d) && d.origin === 'cap-session') continue;
    const t = isObj(d) && typeof d.prepared_at === 'string' ? Date.parse(d.prepared_at) : NaN;
    if (!Number.isNaN(t) && parisDay(new Date(t)) === today) n++;
  }
  return n;
}

// Why an Evaluated row is not prepared today, or null when it may be. Checks run in this order; the first that
// fails is reported.
// A requested row (the candidate pressed « Préparer le dossier ») skips the score floor only. A forced one (an unconfirmed
// offer the candidate asked for: force_unconfirmed in data/prep-requests.json) also skips the aggregator check, and only that one.
// row.tri_verdict: the effective tri verdict ('garde' | 'a_verifier' | 'ecarte' | null), set by loadInput.
export function exclusion(row, legitimacyByReport, dossiers, isRequested, forceUnconfirmed = false) {
  if (typeof row.score !== 'number' || Number.isNaN(row.score)) return 'no score';
  // The morning sort (row.tri_verdict, from data/cap-offres.json) holds even for a requested row; null excludes nothing.
  if (row.tri_verdict === 'ecarte' || row.tri_verdict === 'a_verifier') return `tri ${row.tri_verdict}`;
  if (!isRequested && row.score < MIN_SCORE) return `score below ${MIN_SCORE.toFixed(1)}`;
  const d = dossiers[String(row.num)];
  const state = isObj(d) ? d.state : null;
  if (state === 'pret') return 'dossier ready (pret)';
  if (state === 'a_verifier') return 'dossier awaiting review (a_verifier)';
  if (!Number.isInteger(row.report_num)) return 'no evaluation report';
  if (isSuspicious(legitimacyByReport.get(row.report_num))) return 'legitimacy Suspicious';
  // AGENTS.md "Aggregator Listings": a listing sourced from an aggregator is not a real opening until the employer
  // says so (ruling R15). The candidate may still ask for it, knowingly (force_unconfirmed).
  if (forceUnconfirmed !== true && isUnconfirmed(row)) return 'unconfirmed at employer';
  return null;
}

/**
 * The offers to prepare: Evaluated rows scored ≥ 4.0, not Suspicious, whose URL is not an aggregator listing
 * (unconfirmed at the employer), with no dossier in `pret` or `a_verifier`
 * (an `a_refaire` dossier is prepared again), by score descending then number ascending, at most `max`.
 * `max` is a daily cap: with `today` (YYYY-MM-DD, Europe/Paris), dossiers already prepared that Paris day count
 * against it (never below 0).
 * requested (optional): Map(tracker num → requested_at ISO). Those rows skip the 4.0 floor only (every other
 * exclusion applies), come first by requested_at then number, and still count against the daily cap. When given,
 * every candidate and skipped entry carries `requested: boolean`.
 * forced (optional): Map(tracker num → force_url_key) of the requests made for an unconfirmed offer
 * (force_unconfirmed). A requested row in it whose current URL has that posting key (url-key.mjs postingKey) skips the
 * aggregator check only; its candidate carries `unconfirmed: true` when its URL is an aggregator listing. A missing or
 * different key (another offer at that number), or a number that was not requested, changes nothing.
 * session (optional, the Cap session): only the rows the candidate asked for are listed, the requested rows and those
 * whose dossier is `a_refaire` (a retouche); no daily cap (`max` and `today` are ignored); every other rule holds.
 * rows: [{num, status, score: number|null, company, role, url, report_num: number|null}].
 * legitimacyByReport: Map(report_num → tier). Every Evaluated row left out is in `skipped` with its reason, by
 * number; rows of any other status are not listed at all (the daily routine reads this output).
 */
export function selectForPrep({ rows, legitimacyByReport, store, max = DEFAULT_MAX, today, requested, forced, session = false }) {
  if (!Number.isInteger(max) || max < 0) throw new TypeError('max must be a non-negative integer');
  if (today !== undefined && !(typeof today === 'string' && DAY.test(today))) throw new TypeError('today must be YYYY-MM-DD');
  const dossiers = isObj(store) && isObj(store.dossiers) ? store.dossiers : {};
  const doneToday = today === undefined ? 0 : preparedOn(dossiers, today);
  const cap = session ? Infinity : Math.max(0, max - doneToday);
  const legit = legitimacyByReport instanceof Map ? legitimacyByReport : new Map();
  const reqMap = requested instanceof Map ? requested : null;
  const reqAt = (num) => (reqMap?.has(num) ? Date.parse(reqMap.get(num)) : null);
  const flag = (num, o) => (reqMap ? { ...o, requested: reqMap.has(num) } : o);
  const isForced = (row) => {
    if (reqMap?.has(row.num) !== true || !(forced instanceof Map)) return false;
    const key = forced.get(row.num);
    return typeof key === 'string' && key !== '' && typeof row.url === 'string' && postingKey(row.url) === key;
  };
  const kept = [];
  const skipped = [];
  for (const row of rows ?? []) {
    if (row.status !== 'Evaluated') continue;
    if (session && !reqMap?.has(row.num) && !(isObj(dossiers[String(row.num)]) && dossiers[String(row.num)].state === 'a_refaire')) continue;
    const reason = exclusion(row, legit, dossiers, reqMap?.has(row.num) === true, isForced(row));
    if (reason) skipped.push(flag(row.num, { num: row.num, reason }));
    else kept.push(row);
  }
  kept.sort((a, b) => {
    const ra = reqAt(a.num);
    const rb = reqAt(b.num);
    if (ra !== null && rb !== null) return (ra - rb) || a.num - b.num;
    if (ra !== null) return -1;
    if (rb !== null) return 1;
    return b.score - a.score || a.num - b.num;
  });
  const limitReason = `daily limit reached (max ${max}, ${doneToday} already prepared today)`;
  for (const row of kept.slice(cap)) skipped.push(flag(row.num, { num: row.num, reason: limitReason }));
  skipped.sort((a, b) => a.num - b.num);
  const candidates = kept.slice(0, cap).map((row) => {
    const { num, report_num, company, role, score, url } = row;
    const c = flag(num, { num, report_num, company, role, score, url: url ?? null });
    return isForced(row) && isUnconfirmed(row) ? { ...c, unconfirmed: true } : c;
  });
  return { candidates, skipped };
}

/** Tracker numbers of the dossiers whose letter is `a_completer` and whose `why` is filled in, ascending. */
export function selectLetters(store) {
  const dossiers = isObj(store) && isObj(store.dossiers) ? store.dossiers : {};
  return Object.entries(dossiers)
    .filter(([k, d]) => /^\d+$/.test(k) && isObj(d) && isObj(d.letter) && d.letter.state === 'a_completer'
      && typeof d.letter.why === 'string' && d.letter.why.trim() !== '')
    .map(([k]) => parseInt(k, 10))
    .sort((a, b) => a - b);
}

/**
 * Tracker numbers of the ready dossiers (`pret`) whose row is still `Evaluated` and whose letter waits for a
 * « Pourquoi cette entreprise ? » nobody gave (`a_completer`, `why` empty), ascending. The candidate chose to let the
 * Expert draft that answer instead of blocking the letter (README › « Routine quotidienne », step 6).
 * statusByNum: Map(tracker num → canonical status).
 */
export function selectWhyMissing(store, statusByNum) {
  const dossiers = isObj(store) && isObj(store.dossiers) ? store.dossiers : {};
  const status = statusByNum instanceof Map ? statusByNum : new Map();
  return Object.entries(dossiers)
    .filter(([k, d]) => /^\d+$/.test(k) && isObj(d) && d.state === 'pret' && isObj(d.letter) && d.letter.state === 'a_completer'
      && !(typeof d.letter.why === 'string' && d.letter.why.trim() !== '') && status.get(parseInt(k, 10)) === 'Evaluated')
    .map(([k]) => parseInt(k, 10))
    .sort((a, b) => a - b);
}

// The canonical tier of a `**Legitimacy:**` value. Any mention of "suspicious" (`**Suspicious**`, `⚠️ Suspicious`)
// is Suspicious; otherwise the tier the value starts with, else the value itself.
function legitimacyTier(value) {
  if (typeof value !== 'string') return null;
  if (isSuspicious(value)) return 'Suspicious';
  return TIERS.find((t) => value.toLowerCase().startsWith(t.toLowerCase())) ?? value;
}

const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');

// Tracker rows in the selectForPrep shape, plus the legitimacy of each report they link to. A row that links a
// report number with no reports/NNN-*.md file gets report_num null, so it is skipped as having no report.
export function loadInput(root) {
  const trackerContent = read(resolveTrackerPath(root));
  const lines = trackerContent.replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines);
  const parsed = lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean);
  const statusByNum = trackerStatusByNum(trackerContent);

  const reportsDir = join(root, 'reports');
  const reportFiles = existsSync(reportsDir) ? readdirSync(reportsDir).filter((f) => /^\d+-.*\.md$/.test(f)).sort() : [];
  const summaries = new Map();
  const summaryOf = (n) => {
    if (!summaries.has(n)) {
      const f = reportFiles.find((x) => parseInt(x, 10) === n);
      summaries.set(n, f ? summarizeReport(read(join(reportsDir, f)), n) : null);
    }
    return summaries.get(n);
  };

  const legitimacyByReport = new Map();
  const capItems = readCapOffres(root).items;
  const rows = parsed.map((row) => {
    const reportNum = extractTrackerReportNumbers(row.report, row.notes)[0] ?? null;
    const rep = reportNum != null ? summaryOf(reportNum) : null;
    if (rep) legitimacyByReport.set(reportNum, legitimacyTier(rep.legitimacy));
    // The report's URL is canonical (an aggregator listing confirmed at the employer is re-pointed there); the
    // tracker's is the fallback.
    const url = (rep ? httpsOrNull(rep.url) : null) ?? httpsOrNull(row.url);
    return {
      num: row.num,
      status: statusByNum.get(row.num) ?? null,
      score: /\d/.test(row.score) ? parseScore(row.score) : null,
      company: row.company,
      role: row.role,
      url,
      report_num: rep ? reportNum : null,
      tri_verdict: effectiveVerdict(capItems[String(row.num)]),
    };
  });
  return { rows, legitimacyByReport };
}

const USAGE = 'Usage: node extensions/agents/select-for-prep.mjs [--max N | --session] [--letters | --why-missing]';

function parseArgs(argv) {
  const opts = { max: DEFAULT_MAX, letters: false, whyMissing: false, session: false };
  let maxGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--letters') opts.letters = true;
    else if (a === '--why-missing') opts.whyMissing = true;
    else if (a === '--session') opts.session = true;
    else if (a === '--max' && /^\d+$/.test(argv[i + 1] ?? '')) { opts.max = parseInt(argv[++i], 10); maxGiven = true; }
    else return null;
  }
  if (opts.letters && opts.whyMissing) return null;
  if (opts.session && (maxGiven || opts.letters || opts.whyMissing)) return null;
  return opts;
}

if (isMainModule(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) {
    console.error(USAGE);
    process.exit(1);
  }
  const root = getCareerOpsRoot();
  let store;
  try { store = readDossiers(root); } catch (e) {
    console.error(`cannot read data/dossiers.json: ${e.message}`);
    process.exit(1);
  }
  const out = opts.letters
    ? { letters: selectLetters(store) }
    : opts.whyMissing
    ? { why_missing: selectWhyMissing(store, trackerStatusByNum(read(resolveTrackerPath(root)))) }
    : (() => {
      const items = Object.entries(readPrepRequests(root).items);
      return selectForPrep({
        ...loadInput(root), store, max: opts.max, today: parisDay(new Date()), session: opts.session,
        requested: new Map(items.map(([n, v]) => [Number(n), v.requested_at])),
        forced: new Map(items.filter(([, v]) => v.force_unconfirmed === true && v.force_url_key).map(([n, v]) => [Number(n), v.force_url_key])),
      });
    })();
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}
