// What Cap shows of the tracker beyond the rows themselves: duplicate rows folded into one card, closed or set-aside
// rows archived after 30 days, and the postings the scout set aside at triage (data/discard.log). Pure functions: no
// file reads, time only from `now`.
import { postingKey } from '../../../url-key.mjs';
import { unescapeFormulaCell } from '../../../lib/tsv-formula-escape.mjs';

const DAY_MS = 86400000;
const ARCHIVE_DAYS = 30;
const DISCARDS_DAYS = 30;
const DISCARDS_MAX = 50;
const TEXT_MAX = 120;
const URL_MAX = 500; // an over-long URL is dropped, not cut: a cut URL is a wrong link
// Most advanced first. Hired is not in the spec's list; it is more advanced than Offer.
const STATUS_ORDER = ['Hired', 'Offer', 'Interview', 'Assessment', 'Responded', 'Applied', 'Speculative', 'Evaluated', 'Rejected', 'Discarded', 'SKIP'];
const CLOSED = new Set(['Discarded', 'SKIP', 'Rejected']);
const LINK = /(?:doublon|republication) de #0*(\d+)/giu;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rank = (status) => {
  const i = STATUS_ORDER.indexOf(status);
  return i < 0 ? STATUS_ORDER.length : i;
};
const clip = (s, max) => {
  const cps = [...s];
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : s;
};
const oneLine = (v) => String(v ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
const text = (v) => {
  const t = oneLine(v);
  return t ? clip(t, TEXT_MAX) : null;
};

function keyOf(url) {
  try { return postingKey(String(url ?? '')) || null; } catch { return null; }
}

/** The tracker numbers a row says it duplicates: « doublon de #N » / « republication de #N » in its notes, and doublon_de. */
function linksOf(app, capItems) {
  const out = [];
  for (const m of String(app.notes ?? '').matchAll(LINK)) out.push(parseInt(m[1], 10));
  const item = isObj(capItems) && Object.hasOwn(capItems, String(app.num)) ? capItems[String(app.num)] : null;
  if (isObj(item) && Number.isInteger(item.doublon_de)) out.push(item.doublon_de);
  return out;
}

/**
 * Folds rows linked as duplicates into one card. Links are explicit only (see linksOf) and read both ways, so a chain
 * (7 -> 5 -> 3) or a cycle (3 <-> 5) gives one card. The card kept is the most advanced status (STATUS_ORDER), then the
 * smallest number; it keeps its own fields, stays where it was in the list and gains `sources: [{num, url}]` (itself
 * first, then the absorbed rows by number). Absorbed rows leave the list. A card that absorbed nothing has no sources.
 */
export function mergeDoublons(apps, capItems) {
  const list = Array.isArray(apps) ? apps : [];
  const byNum = new Map(list.map((a) => [a.num, a]));
  const parent = new Map(list.map((a) => [a.num, a.num]));
  const find = (n) => {
    let r = n;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(n) !== r) { const next = parent.get(n); parent.set(n, r); n = next; }
    return r;
  };
  for (const a of list) {
    for (const target of linksOf(a, capItems)) {
      if (target === a.num || !byNum.has(target)) continue;
      const ra = find(a.num);
      const rb = find(target);
      if (ra !== rb) parent.set(ra, rb);
    }
  }
  const groups = new Map();
  for (const a of list) {
    const r = find(a.num);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(a);
  }
  const keptOf = new Map();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((x, y) => rank(x.status) - rank(y.status) || x.num - y.num);
    const kept = sorted[0];
    const rest = members.filter((m) => m !== kept).sort((x, y) => x.num - y.num);
    keptOf.set(kept.num, { ...kept, sources: [kept, ...rest].map((m) => ({ num: m.num, url: m.url ?? null })) });
    for (const m of rest) keptOf.set(m.num, null);
  }
  const out = [];
  for (const a of list) {
    if (!keptOf.has(a.num)) out.push(a);
    else if (keptOf.get(a.num)) out.push(keptOf.get(a.num));
  }
  return out;
}

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Whole days from a YYYY-MM-DD day to the Paris day of `now`, or null when the day is not a real date. */
function daysSince(day, now) {
  const d = String(day ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) return null;
  return Math.round((Date.parse(`${dayFmt.format(now)}T00:00:00Z`) - t) / DAY_MS);
}

/**
 * Leaves out of the dashboard: Discarded, SKIP and Rejected rows whose last status change (else the row date) is more
 * than 30 days old (Paris days), and Evaluated rows whose effective verdict is `ecarte` since more than 30 days
 * (tri.at, the date of the decision that counts). A row with no usable date stays.
 */
export function archive(apps, now) {
  return (Array.isArray(apps) ? apps : []).filter((a) => {
    if (CLOSED.has(a.status)) {
      const days = daysSince(a.last_change ?? a.date, now);
      return days === null || days <= ARCHIVE_DAYS;
    }
    if (a.status === 'Evaluated' && isObj(a.tri) && a.tri.verdict === 'ecarte') {
      const t = typeof a.tri.at === 'string' ? Date.parse(a.tri.at) : NaN;
      return Number.isNaN(t) || now.getTime() - t <= ARCHIVE_DAYS * DAY_MS;
    }
    return true;
  });
}

/** scan-history.tsv text -> Map(postingKey -> {company, title}), columns read by header name, first row wins. */
function scanIndex(content) {
  const index = new Map();
  const lines = String(content ?? '').split(/\r?\n/);
  const header = (lines.shift() ?? '').split('\t');
  const iUrl = header.indexOf('url');
  const iCompany = header.indexOf('company');
  const iTitle = header.indexOf('title');
  if (iUrl < 0) return index;
  const cell = (cells, i) => (i < 0 ? '' : unescapeFormulaCell(cells[i] ?? '').trim());
  for (const line of lines) {
    if (!line) continue;
    const cells = line.split('\t');
    const key = keyOf(cell(cells, iUrl));
    if (key && !index.has(key)) index.set(key, { company: cell(cells, iCompany), title: cell(cells, iTitle) });
  }
  return index;
}

/** The posting keys of the « Pending » lines of pipeline.md (`- [ ] <url> …`). */
function pendingKeys(content) {
  const keys = new Set();
  for (const line of String(content ?? '').split(/\r?\n/)) {
    const m = /^\s*-\s*\[ \]\s*(\S+)/.exec(line);
    const k = m ? keyOf(m[1].replace(/\|.*$/, '')) : null;
    if (k) keys.add(k);
  }
  return keys;
}

function httpsUrl(raw) {
  const u = String(raw ?? '').trim();
  if (!u || [...u].length > URL_MAX) return null;
  try { return new URL(u).protocol === 'https:' ? u : null; } catch { return null; }
}

/**
 * The postings set aside at triage (data/discard.log lines `{ISO}\t{url}\t{raison}`) that Cap still shows: lines of
 * the last 30 days with an https URL, not already in the tracker (`apps`, any URL they carry) nor Pending in
 * pipeline.md (compared by posting key), one line per URL (the latest; the later line on a tie). company and role come from scan-history.tsv
 * (columns company and title), else the URL host and null. At most 50, newest first; every text at most 120
 * characters. A damaged line (no tab, invalid date, another scheme) is skipped.
 */
export function triageDiscards(discardLogContent, scanHistoryContent, pipelineContent, apps, now) {
  const known = pendingKeys(pipelineContent);
  for (const a of Array.isArray(apps) ? apps : []) {
    const k = isObj(a) && a.url ? keyOf(a.url) : null;
    if (k) known.add(k);
  }
  const latest = new Map();
  for (const line of String(discardLogContent ?? '').split(/\r?\n/)) {
    const c = line.split('\t');
    if (c.length < 3) continue;
    const at = c[0].trim();
    const t = ISO.test(at) ? Date.parse(at) : NaN;
    if (Number.isNaN(t) || now.getTime() - t > DISCARDS_DAYS * DAY_MS) continue;
    const url = httpsUrl(c[1]);
    const key = url ? keyOf(url) : null;
    if (!key || known.has(key)) continue;
    // one line per URL: the latest (the log is append-only; a line out of date order does not undo a newer one)
    const prev = latest.get(key);
    if (prev && prev.t > t) continue;
    latest.set(key, { url, raison: text(c.slice(2).join(' ')), at, t });
  }
  const scan = scanIndex(scanHistoryContent);
  return [...latest.entries()]
    .sort(([, a], [, b]) => b.t - a.t)
    .slice(0, DISCARDS_MAX)
    .map(([key, e]) => {
      const s = scan.get(key);
      return {
        url: e.url,
        company: text(s && s.company) ?? text(new URL(e.url).hostname),
        role: text(s && s.title),
        raison: e.raison,
        at: e.at,
      };
    });
}
