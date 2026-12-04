#!/usr/bin/env node
// Read-only CLI: the kept offers old enough to be re-checked online.
//   node extensions/agents/expirees.mjs list [--today AAAA-MM-JJ]
//   → {"items":[{num, company, url}]}
// A row is listed when: status Evaluated; effective tri verdict garde, a_verifier or none; no validated dossier;
// first seen (first_seen_at as a Paris day, else the tracker row date) more than 10 days ago; verifiee_at null or
// more than 7 days ago (Paris days); https URL. Sorted by number. Writes nothing: the re-check itself is the routine's.
import { readFileSync, existsSync } from 'node:fs';
import { getCareerOpsRoot, resolveTrackerPath } from '../../path-resolver.mjs';
import { resolveColumns, parseTrackerRow } from '../../tracker-parse.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { readDossiers } from './lib/dossiers.mjs';
import { readCapOffres, effectiveVerdict } from './lib/cap-offres.mjs';
import { loadInput, parisDay } from './select-for-prep.mjs';

export const SEEN_OVER_DAYS = 10;
export const CHECKED_OVER_DAYS = 7;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (d) => {
  if (typeof d !== 'string' || !DAY.test(d)) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d ? null : Math.round(t / 86400000);
};
const isoDay = (iso) => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : dayNumber(parisDay(new Date(t)));
};

/** Rows {num, status, company, url, date} to re-check at `today` (Paris YYYY-MM-DD). Pure. */
export function listExpirees({ rows, reg, store, today }) {
  const t = dayNumber(today);
  if (t === null) throw new TypeError('today must be YYYY-MM-DD');
  const items = [];
  for (const r of rows) {
    if (r.status !== 'Evaluated' || typeof r.url !== 'string' || !r.url.startsWith('https://')) continue;
    const item = reg.items[String(r.num)];
    const verdict = effectiveVerdict(item);
    if (verdict !== null && verdict !== 'garde' && verdict !== 'a_verifier') continue;
    if (store.dossiers[String(r.num)]?.validated_at) continue;
    const seen = isoDay(item?.first_seen_at) ?? dayNumber(String(r.date ?? '').trim());
    if (seen === null || t - seen <= SEEN_OVER_DAYS) continue;
    const checked = isoDay(item?.verifiee_at);
    if (checked !== null && t - checked <= CHECKED_OVER_DAYS) continue;
    items.push({ num: r.num, company: r.company, url: r.url });
  }
  return { items: items.sort((a, b) => a.num - b.num) };
}

const USAGE = 'Usage: node extensions/agents/expirees.mjs list [--today AAAA-MM-JJ]';

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  let today = parisDay(new Date());
  let ok = args[0] === 'list';
  for (let i = 1; i < args.length && ok; i++) {
    if (args[i] === '--today' && dayNumber(args[i + 1]) !== null) today = args[++i];
    else ok = false;
  }
  if (!ok) {
    console.error(USAGE);
    process.exit(1);
  }
  const root = getCareerOpsRoot();
  try {
    const store = readDossiers(root);
    const trackerPath = resolveTrackerPath(root);
    const lines = (existsSync(trackerPath) ? readFileSync(trackerPath, 'utf8') : '').replace(/\r/g, '').split('\n');
    const colmap = resolveColumns(lines);
    const dateByNum = new Map(lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean).map((r) => [r.num, r.date]));
    const rows = loadInput(root).rows.map((r) => ({ ...r, date: dateByNum.get(r.num) }));
    process.stdout.write(`${JSON.stringify(listExpirees({ rows, reg: readCapOffres(root), store, today }), null, 2)}\n`);
  } catch (e) {
    console.error(`cannot list expired-offer candidates (data/dossiers.json?): ${e.message}`);
    process.exit(1);
  }
}
