/**
 * posting-age.mjs — age of a posting and ATS family of its URL.
 * Pure functions (no file reads, no clock): shared by the dashboard snapshot
 * and the routine's aging CLI. "today" is always passed in.
 */
import { postingKey } from '../../../url-key.mjs';
import { unescapeFormulaCell } from '../../../lib/tsv-formula-escape.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Whole days since an ISO date (UTC), or null when not a real calendar date. */
function dayNumber(iso) {
  if (typeof iso !== 'string' || !ISO.test(iso)) return null;
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null;
  return Math.round(t / 86400000);
}

function keyOf(url) {
  try { return postingKey(String(url ?? '')) || null; } catch { return null; }
}

// scan-history.tsv text → Map(postingKey → value of column `column`), columns read by header name, first row wins.
function columnIndex(content, column) {
  const index = new Map();
  const lines = String(content ?? '').split(/\r?\n/);
  const header = (lines.shift() ?? '').split('\t');
  const iUrl = header.indexOf('url');
  const iCol = header.indexOf(column);
  if (iUrl < 0 || iCol < 0) return index;
  for (const line of lines) {
    if (!line) continue;
    const cells = line.split('\t');
    const value = unescapeFormulaCell(cells[iCol] ?? '').trim();
    const key = keyOf(unescapeFormulaCell(cells[iUrl] ?? '').trim());
    if (value && key && !index.has(key)) index.set(key, value);
  }
  return index;
}

/** scan-history.tsv text → Map(postingKey → posted_at), columns read by header name. */
export const postedIndex = (content) => columnIndex(content, 'posted_at');

/** scan-history.tsv text → Map(postingKey → location), columns read by header name. */
export const locationIndex = (content) => columnIndex(content, 'location');

/** The location of a posting from a locationIndex, looked up by the posting key of the first URL that has one, else null. */
export function locationOf(urls, index) {
  for (const u of Array.isArray(urls) ? urls : []) {
    const k = u ? keyOf(u) : null;
    const v = k ? index?.get(k) : null;
    if (v) return v;
  }
  return null;
}

/** pipeline.md text → {byReport: Map(num → {url, posted}), byUrl: Map(postingKey → posted)}. */
export function pipelinePosted(content) {
  const byReport = new Map();
  const byUrl = new Map();
  for (const line of String(content ?? '').split(/\r?\n/)) {
    const m = /^\s*-\s*\[[ xX]\]\s*(.*)$/.exec(line);
    if (!m) continue;
    const parts = m[1].split('|').map((s) => s.trim());
    let num = null;
    const n = /^#(\d+)$/.exec(parts[0]);
    if (n) { num = Number(n[1]); parts.shift(); }
    const url = parts[0] ?? '';
    if (!/^https?:\/\//i.test(url)) continue;
    const p = /(?:^|\|)\s*posted:\s*(\S*)/.exec(m[1]);
    const posted = p ? p[1] : '';
    if (num !== null) byReport.set(num, { url, posted });
    const key = keyOf(url);
    if (key && posted && !byUrl.has(key)) byUrl.set(key, posted);
  }
  return { byReport, byUrl };
}

/**
 * Age of a posting: scan-history posted_at > pipeline posted: > evaluatedOn ('vue').
 * A date that is empty, non-ISO, impossible or after `today` is skipped.
 * @returns {{on: string, basis: 'publiee'|'vue', days: number}|null}
 */
export function postingAge({ urls = [], reportNum, evaluatedOn, index, pipeline, today } = {}) {
  const t = dayNumber(today);
  if (t === null) return null;
  const usable = (d) => {
    const n = dayNumber(d);
    return n !== null && n <= t ? n : null;
  };
  const list = Array.isArray(urls) ? urls.filter(Boolean) : [];
  const fromReport = reportNum != null ? pipeline?.byReport?.get(Number(reportNum)) : null;
  const keys = [...list, fromReport?.url].filter(Boolean).map(keyOf).filter(Boolean);
  const done = (on, n, basis) => ({ on, basis, days: t - n });

  for (const k of keys) {
    const on = index?.get(k);
    const n = usable(on);
    if (n !== null) return done(on, n, 'publiee');
  }
  const pipeDates = [];
  for (const k of keys) pipeDates.push(pipeline?.byUrl?.get(k));
  pipeDates.push(fromReport?.posted);
  for (const on of pipeDates) {
    const n = usable(on);
    if (n !== null) return done(on, n, 'publiee');
  }
  const n = usable(evaluatedOn);
  return n !== null ? done(evaluatedOn, n, 'vue') : null;
}

const ATS_HOSTS = [
  ['workday', (h) => h.endsWith('.myworkdayjobs.com') || h.endsWith('.myworkdaysite.com')],
  ['smartrecruiters', (h) => h === 'jobs.smartrecruiters.com'],
  ['teamtailor', (h) => h === 'teamtailor.com' || h.endsWith('.teamtailor.com')],
  ['wttj', (h) => h === 'welcometothejungle.com' || h.endsWith('.welcometothejungle.com')],
  ['lever', (h) => h === 'jobs.lever.co' || h === 'jobs.eu.lever.co'],
  ['greenhouse', (h) => h === 'boards.greenhouse.io' || h === 'job-boards.greenhouse.io' || h === 'boards.eu.greenhouse.io'],
  ['ashby', (h) => h === 'jobs.ashbyhq.com'],
  ['workable', (h) => h === 'apply.workable.com'],
];

/** ATS family from the URL host (exact job-board hosts only), else null. */
export function atsOf(url) {
  let u;
  try { u = new URL(String(url ?? '')); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  for (const [name, test] of ATS_HOSTS) if (test(host)) return name;
  return null;
}
