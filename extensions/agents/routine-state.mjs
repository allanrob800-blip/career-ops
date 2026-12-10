#!/usr/bin/env node
// Catch-up state of the daily routine, in data/routine-state.json: { schema: 1, employer_queries_last_run: "AAAA-MM-JJ" | null }.
//   node extensions/agents/routine-state.mjs due-employer-queries [--today J]  → {"due": bool, "last_run": "J"|null}
//   node extensions/agents/routine-state.mjs mark-employer-queries [--today J] → writes employer_queries_last_run
//   node extensions/agents/routine-state.mjs mark-run [--at ISO] [--echec "étape|cause"]...  → writes last_run { at, echecs }
// Days are Europe/Paris days. due: Monday, or no usable last run, or a last run more than 7 days ago.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { parisDay } from './select-for-prep.mjs';

const SCHEMA = 1;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const routineStatePath = (root) => join(root, 'data', 'routine-state.json');

/** Whole days since 1970 of a real YYYY-MM-DD date, else null. */
function dayNumber(d) {
  if (typeof d !== 'string' || !DAY.test(d)) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d ? null : Math.round(t / 86400000);
}

/** employer_queries_last_run, or null when the file is absent, invalid or holds no real date. */
export function readLastRun(root) {
  let doc;
  try { doc = JSON.parse(readFileSync(routineStatePath(root), 'utf8')); } catch { return null; }
  if (!isObj(doc) || doc.schema !== SCHEMA) return null;
  return dayNumber(doc.employer_queries_last_run) === null ? null : doc.employer_queries_last_run;
}

/** The weekly employer queries are due on Mondays, with no usable last run, or when the last run is over 7 days old. */
export function employerQueriesDue(lastRun, today) {
  const t = dayNumber(today);
  if (t === null) throw new TypeError('today must be YYYY-MM-DD');
  if (new Date(t * 86400000).getUTCDay() === 1) return true;
  const l = dayNumber(lastRun);
  return l === null || t - l > 7;
}

function readDoc(root) {
  try {
    const doc = JSON.parse(readFileSync(routineStatePath(root), 'utf8'));
    return isObj(doc) && doc.schema === SCHEMA ? doc : {};
  } catch { return {}; }
}

const validEchec = (e) => isObj(e) && typeof e.etape === 'string' && e.etape !== '' && typeof e.cause === 'string' && e.cause !== '';

/** last_run as { at, echecs: [{etape, cause}] }, or null when absent or malformed (invalid echec entries are dropped). */
export function readRunStatus(root) {
  const lr = readDoc(root).last_run;
  if (!isObj(lr) || typeof lr.at !== 'string' || Number.isNaN(Date.parse(lr.at)) || !Array.isArray(lr.echecs)) return null;
  return { at: lr.at, echecs: lr.echecs.filter(validEchec).map((e) => ({ etape: e.etape, cause: e.cause })) };
}

/** Writes the state atomically (a temporary file beside it, then a rename over it), keeping the fields it is not changing. */
function writeDoc(root, doc) {
  const file = routineStatePath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ schema: SCHEMA, ...doc }, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function writeLastRun(root, day) {
  if (dayNumber(day) === null) throw new TypeError('day must be YYYY-MM-DD');
  const { schema, ...rest } = readDoc(root);
  writeDoc(root, { ...rest, employer_queries_last_run: day });
}

export function writeRunStatus(root, { at, echecs }) {
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) throw new TypeError('at must be an ISO datetime');
  if (!Array.isArray(echecs)) throw new TypeError('echecs must be an array');
  const { schema, ...rest } = readDoc(root);
  writeDoc(root, { ...rest, last_run: { at, echecs: echecs.filter(validEchec).map((e) => ({ etape: e.etape, cause: e.cause })) } });
}

/** "étape|cause" split on the first |; both parts trimmed, 1..120 chars, no control characters. Else null. */
function parseEchec(v) {
  if (typeof v !== 'string') return null;
  const i = v.indexOf('|');
  if (i < 0) return null;
  const etape = v.slice(0, i).trim();
  const cause = v.slice(i + 1).trim();
  for (const x of [etape, cause]) if (x.length < 1 || x.length > 120 || /[\u0000-\u001f\u007f-\u009f]/.test(x)) return null;
  return { etape, cause };
}

const USAGE = 'Usage: node extensions/agents/routine-state.mjs due-employer-queries|mark-employer-queries [--today AAAA-MM-JJ] | mark-run [--at ISO] [--echec "étape|cause"]...';

if (isMainModule(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'mark-run') {
    let at = new Date().toISOString();
    const echecs = [];
    let ok = true;
    for (let i = 0; i < rest.length && ok; i++) {
      if (rest[i] === '--at' && typeof rest[i + 1] === 'string' && !Number.isNaN(Date.parse(rest[i + 1]))) at = rest[++i];
      else if (rest[i] === '--echec' && parseEchec(rest[i + 1])) echecs.push(parseEchec(rest[++i]));
      else ok = false;
    }
    if (!ok) {
      console.error(USAGE);
      process.exit(1);
    }
    try { writeRunStatus(getCareerOpsRoot(), { at, echecs }); } catch (e) {
      console.error(`cannot write data/routine-state.json: ${e.message}`);
      process.exit(1);
    }
    process.stdout.write(`${JSON.stringify({ ok: true, last_run: { at, echecs } })}\n`);
    process.exit(0);
  }
  let today = parisDay(new Date());
  let ok = cmd === 'due-employer-queries' || cmd === 'mark-employer-queries';
  for (let i = 0; i < rest.length && ok; i++) {
    if (rest[i] === '--today' && dayNumber(rest[i + 1]) !== null) today = rest[++i];
    else ok = false;
  }
  if (!ok) {
    console.error(USAGE);
    process.exit(1);
  }
  const root = getCareerOpsRoot();
  if (cmd === 'mark-employer-queries') {
    try { writeLastRun(root, today); } catch (e) {
      console.error(`cannot write data/routine-state.json: ${e.message}`);
      process.exit(1);
    }
    process.stdout.write(`${JSON.stringify({ employer_queries_last_run: today })}\n`);
  } else {
    const last = readLastRun(root);
    process.stdout.write(`${JSON.stringify({ due: employerQueriesDue(last, today), last_run: last })}\n`);
  }
}
