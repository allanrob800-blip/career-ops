#!/usr/bin/env node
// Read-only CLI: the ready dossiers the candidate left waiting, and their old postings.
//   node extensions/agents/aging.mjs [--today AAAA-MM-JJ]
//   → {"ready_over_3_days":[{num, company, days}], "postings_over_21_days":[{num, company, days}]}
// Population: dossiers `pret`, not validated, whose tracker row is Evaluated and whose effective tri verdict (data/cap-offres.json) is not ecarte or a_verifier. ready_over_3_days: days since
// prepared_at (Paris day) > 3. postings_over_21_days: the posting age from a publication date (never the « vue »
// basis) > 21. Both sorted by days, descending. Writes nothing.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, resolveTrackerPath } from '../../path-resolver.mjs';
import { resolveColumns, parseTrackerRow, extractTrackerReportNumbers } from '../../tracker-parse.mjs';
import { trackerStatusByNum } from '../../stats.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { summarizeReport } from '../dashboard/lib/report-summary.mjs';
import { readDossiers } from './lib/dossiers.mjs';
import { postedIndex, pipelinePosted, postingAge } from './lib/posting-age.mjs';
import { readCapOffres, effectiveVerdict } from './lib/cap-offres.mjs';
import { parisDay } from './select-for-prep.mjs';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const dayNumber = (d) => {
  if (typeof d !== 'string' || !DAY.test(d)) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d ? null : Math.round(t / 86400000);
};
const httpsOrNull = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);

/** The two aging lists for `today` (Paris day). Pure but for reading files under `root`. */
export function aging(root, today) {
  const t = dayNumber(today);
  if (t === null) throw new TypeError('today must be YYYY-MM-DD');
  const store = readDossiers(root);
  const trackerContent = read(resolveTrackerPath(root));
  const lines = trackerContent.replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines);
  const rowByNum = new Map(lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean).map((r) => [r.num, r]));
  const status = trackerStatusByNum(trackerContent);
  const index = postedIndex(read(join(root, 'data', 'scan-history.tsv')));
  const pipeline = pipelinePosted(read(join(root, 'data', 'pipeline.md')));
  const reportsDir = join(root, 'reports');
  const reportFiles = existsSync(reportsDir) ? readdirSync(reportsDir).filter((f) => /^\d+-.*\.md$/.test(f)).sort() : [];

  const capItems = readCapOffres(root).items;
  const ready = [];
  const old = [];
  for (const [k, d] of Object.entries(store.dossiers)) {
    if (!/^\d+$/.test(k) || !isObj(d) || d.state !== 'pret' || d.validated_at) continue;
    const num = parseInt(k, 10);
    const row = rowByNum.get(num);
    if (!row || status.get(num) !== 'Evaluated') continue;
    const verdict = effectiveVerdict(capItems[String(num)]);
    if (verdict === 'ecarte' || verdict === 'a_verifier') continue;
    const prepared = typeof d.prepared_at === 'string' ? Date.parse(d.prepared_at) : NaN;
    if (Number.isNaN(prepared)) continue;
    const days = t - dayNumber(parisDay(new Date(prepared)));
    if (days > 3) ready.push({ num, company: row.company, days });

    const reportNum = extractTrackerReportNumbers(row.report, row.notes)[0] ?? null;
    const f = reportNum != null ? reportFiles.find((x) => parseInt(x, 10) === reportNum) : null;
    const rep = f ? summarizeReport(read(join(reportsDir, f)), reportNum) : null;
    const url = (rep ? httpsOrNull(rep.url) : null) ?? httpsOrNull(row.url);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(row.date ?? '').trim()) ? String(row.date).trim() : null;
    const age = postingAge({ urls: [url], reportNum, evaluatedOn: date, index, pipeline, today });
    if (age && age.basis === 'publiee' && age.days > 21) old.push({ num, company: row.company, days: age.days });
  }
  const byDays = (a, b) => b.days - a.days || a.num - b.num;
  return { ready_over_3_days: ready.sort(byDays), postings_over_21_days: old.sort(byDays) };
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  let today = parisDay(new Date());
  let ok = true;
  for (let i = 0; i < args.length && ok; i++) {
    if (args[i] === '--today' && dayNumber(args[i + 1]) !== null) today = args[++i];
    else ok = false;
  }
  if (!ok) {
    console.error('Usage: node extensions/agents/aging.mjs [--today AAAA-MM-JJ]');
    process.exit(1);
  }
  try {
    process.stdout.write(`${JSON.stringify(aging(getCareerOpsRoot(), today), null, 2)}\n`);
  } catch (e) {
    console.error(`cannot compute aging: ${e.message}`);
    process.exit(1);
  }
}
