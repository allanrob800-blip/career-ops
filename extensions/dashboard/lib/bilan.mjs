// snapshot.bilan: what the routine found, counted over the last 7 Paris days and over the last run's own day.
import { resolveColumns, parseTrackerRow } from '../../../tracker-parse.mjs';

const dayFmt = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const parisDay = (d) => dayFmt.format(d);
const SEMAINE_JOURS = 7;
const RETENUE_MIN = 4.0;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// [{day, status}] of scan-history.tsv, columns found by header name.
function scanRows(content) {
  const lines = String(content ?? '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (!lines.length) return [];
  const head = lines[0].split('\t').map((h) => h.trim());
  const iDay = head.indexOf('first_seen');
  const iStatus = head.indexOf('status');
  if (iDay < 0) return [];
  return lines.slice(1).map((l) => {
    const c = l.split('\t');
    return { day: (c[iDay] ?? '').trim(), status: iStatus < 0 ? '' : (c[iStatus] ?? '').trim() };
  }).filter((r) => ISO_DAY.test(r.day));
}

// [{day, score}] of the tracker rows dated YYYY-MM-DD.
function trackerRows(content) {
  const lines = String(content ?? '').replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines);
  return lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean).map((r) => ({
    day: String(r.date ?? '').trim(),
    score: parseFloat(String(r.score ?? '').replace(/\*/g, '')),
  })).filter((r) => ISO_DAY.test(r.day));
}

function count(scan, tracker, from, to) {
  const inRange = (r) => r.day >= from && r.day <= to;
  const seen = scan.filter(inRange);
  const evaluated = tracker.filter(inRange);
  return {
    vues: seen.length,
    gardees: seen.filter((r) => r.status === 'added').length,
    evaluees: evaluated.length,
    retenues: evaluated.filter((r) => r.score >= RETENUE_MIN).length,
  };
}

export function computeBilan({ scanHistoryContent, trackerContent, routineAt, now }) {
  const scan = scanRows(scanHistoryContent);
  const tracker = trackerRows(trackerContent);
  const today = parisDay(now);
  const semaine = count(scan, tracker, addDays(today, -(SEMAINE_JOURS - 1)), today);
  const at = typeof routineAt === 'string' ? routineAt : null;
  const ts = at ? new Date(at) : null;
  if (!ts || Number.isNaN(ts.getTime())) return { semaine, dernier_passage: null };
  const day = parisDay(ts);
  return { semaine, dernier_passage: { at, ...count(scan, tracker, day, day) } };
}
