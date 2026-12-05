#!/usr/bin/env node
// Deterministic tri of the Evaluated offers, written to data/cap-offres.json. Never touches the tracker.
//   node extensions/agents/tri.mjs run [--num N]... [--backfill] [--offline]
//   → {"garde":[n…],"a_verifier":[n…],"ecarte":[n…],"sans_tri":[n…],"geocodage_echec":bool}   (effective verdicts)
// Exit 0 ok, 2 missing/invalid cap_tri, 3 data/cap-offres.json exists but is unreadable (left untouched), 1 bad usage. --backfill dates first_seen_at from the tracker row (12:00 Paris).
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, resolveTrackerPath } from '../../path-resolver.mjs';
import { resolveColumns, parseTrackerRow } from '../../tracker-parse.mjs';
import { trackerStatusByNum } from '../../stats.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { readCapOffresForWrite, writeCapOffres, itemOf, effectiveVerdict } from './lib/cap-offres.mjs';
import { geocodeCommune, normCommune } from './lib/geo.mjs';
import { readTriRules, decide, isKnownFamille, parisNoonIso } from './lib/tri.mjs';

const USAGE = 'Usage: node extensions/agents/tri.mjs run [--num N]... [--backfill] [--offline]';
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');

function parseArgs(argv) {
  if (argv[0] !== 'run') return null;
  const o = { nums: [], backfill: false, offline: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--backfill') o.backfill = true;
    else if (a === '--offline') o.offline = true;
    else if (a === '--num' && /^[1-9]\d*$/.test(argv[i + 1] ?? '')) o.nums.push(parseInt(argv[++i], 10));
    else return null;
  }
  return o;
}

/** Runs the tri on {root}; returns the output object. Throws {code: 'rules'} without valid rules. */
export async function runTri(root, { nums = [], backfill = false, offline = false, fetchJson } = {}) {
  const rules = readTriRules(read(join(root, 'config', 'profile.yml')));
  if (!rules) throw Object.assign(new Error('cap_tri absent ou invalide dans config/profile.yml'), { code: 'rules' });
  const content = read(resolveTrackerPath(root));
  const lines = content.replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines);
  const status = trackerStatusByNum(content);
  const rows = lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean)
    .filter((r) => status.get(r.num) === 'Evaluated' && (nums.length === 0 || nums.includes(r.num)));
  let reg;
  try { reg = readCapOffresForWrite(root); } catch (e) { throw Object.assign(e, { code: 'registry' }); }
  const out = { garde: [], a_verifier: [], ecarte: [], sans_tri: [], geocodage_echec: false };
  const now = new Date().toISOString();
  const geoOpts = { root, offline, ...(fetchJson ? { fetchJson } : {}) };
  const memo = new Map();
  for (const row of rows) {
    const item = itemOf(reg, row.num);
    if (!item.first_seen_at) item.first_seen_at = (backfill ? parisNoonIso(row.date) : null) ?? now;
    const t = item.tri;
    if (t.famille !== null || t.commune !== null) {
      let coords = null;
      if (t.commune !== null && isKnownFamille(t.famille, rules)) {
        const nk = normCommune(t.commune);
        if (!memo.has(nk)) memo.set(nk, await geocodeCommune(t.commune, geoOpts));
        const g = memo.get(nk);
        coords = g.coords;
        if (g.source === 'erreur') out.geocodage_echec = true;
      }
      const d = decide(t, coords, rules);
      // A verdict keeps its date while it holds, so archive() can age it out of « Écartées » (set-tri resets at).
      if (t.verdict !== d.verdict || t.raison !== d.raison || !t.at) t.at = now;
      t.verdict = d.verdict;
      t.raison = d.raison;
    }
    const v = effectiveVerdict(item);
    out[v ?? 'sans_tri'].push(row.num);
  }
  writeCapOffres(root, reg);
  return out;
}

if (isMainModule(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts) {
    console.error(USAGE);
    process.exit(1);
  }
  try {
    process.stdout.write(`${JSON.stringify(await runTri(getCareerOpsRoot(), opts))}\n`);
  } catch (e) {
    if (e.code !== 'rules' && e.code !== 'registry') throw e;
    process.stdout.write(`${JSON.stringify({ error: e.message })}\n`);
    process.exit(e.code === 'rules' ? 2 : 3);
  }
}
