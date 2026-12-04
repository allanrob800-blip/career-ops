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

/** The posting key of a URL (url-key.mjs postingKey), or null. */
export function keyOf(url) {
  try { return postingKey(String(url ?? '')) || null; } catch { return null; }
}

/** The tracker numbers a row says it duplicates in its own notes: « doublon de #N » / « republication de #N ». */
function noteLinks(app) {
  return [...String(app.notes ?? '').matchAll(LINK)].map((m) => parseInt(m[1], 10));
}

/**
 * Folds rows linked as duplicates into one card. Grouping is by explicit link only, never by a shared number: two
 * rows that merely carry the same `#` (a tracker defect that verify-pipeline / dedup-tracker handle) both stay.
 * Links: the row's own note (« doublon de #N » / « republication de #N »), and `capItems[num].doublon_de`. Links are
 * read both ways, so a chain (7 -> 5 -> 3) or a cycle (3 <-> 5) gives one card. When a number names several rows,
 * the first of them in list order stands for it, both as a link target and as the row `capItems[num]` belongs to.
 * A link to the row's own number or to a number not in the list is ignored. The card kept is the most advanced
 * status (STATUS_ORDER), then the smallest number, then the earliest row; it keeps its own fields, stays where it
 * was in the list and gains `sources: [{num, url}]` (itself first, then the absorbed rows by number, then list
 * order). Absorbed rows leave the list. A card that absorbed nothing has no sources.
 */
export function mergeDoublons(apps, capItems) {
  const list = Array.isArray(apps) ? apps : [];
  const firstIndex = new Map();
  list.forEach((a, i) => { if (!firstIndex.has(a.num)) firstIndex.set(a.num, i); });
  const parent = list.map((_, i) => i);
  const find = (i) => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) { const next = parent[i]; parent[i] = r; i = next; }
    return r;
  };
  list.forEach((a, i) => {
    const targets = noteLinks(a);
    const item = firstIndex.get(a.num) === i && isObj(capItems) && Object.hasOwn(capItems, String(a.num)) ? capItems[String(a.num)] : null;
    if (isObj(item) && Number.isInteger(item.doublon_de)) targets.push(item.doublon_de);
    for (const target of targets) {
      if (target === a.num || !firstIndex.has(target)) continue;
      const ra = find(i);
      const rb = find(firstIndex.get(target));
      if (ra !== rb) parent[ra] = rb;
    }
  });
  const groups = new Map();
  list.forEach((_, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  });
  const keptAt = new Map(); // row index -> the merged card, or null for an absorbed row
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const byRank = [...members].sort((x, y) => rank(list[x].status) - rank(list[y].status) || list[x].num - list[y].num || x - y);
    const kept = byRank[0];
    const rest = members.filter((m) => m !== kept).sort((x, y) => list[x].num - list[y].num || x - y);
    keptAt.set(kept, { ...list[kept], sources: [kept, ...rest].map((m) => ({ num: list[m].num, url: list[m].url ?? null })) });
    for (const m of rest) keptAt.set(m, null);
  }
  const out = [];
  list.forEach((a, i) => {
    if (!keptAt.has(i)) out.push(a);
    else if (keptAt.get(i)) out.push(keptAt.get(i));
  });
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
export function scanIndex(content) {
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

/** The posting keys of the pending lines of pipeline.md: `- [ ] <url> …`, and `- [!] <url> …` (JD unavailable). */
export function pendingKeys(content) {
  const keys = new Set();
  for (const line of String(content ?? '').split(/\r?\n/)) {
    const m = /^\s*-\s*\[[ !]\]\s*(\S+)/.exec(line);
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
