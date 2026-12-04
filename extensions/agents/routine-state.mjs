#!/usr/bin/env node
// Catch-up state of the daily routine, in data/routine-state.json: { schema: 1, employer_queries_last_run: "AAAA-MM-JJ" | null }.
//   node extensions/agents/routine-state.mjs due-employer-queries [--today J]  → {"due": bool, "last_run": "J"|null}
//   node extensions/agents/routine-state.mjs mark-employer-queries [--today J] → writes employer_queries_last_run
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

/** Writes the state atomically: a temporary file beside it, then a rename over it. */
export function writeLastRun(root, day) {
  if (dayNumber(day) === null) throw new TypeError('day must be YYYY-MM-DD');
  const file = routineStatePath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ schema: SCHEMA, employer_queries_last_run: day }, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

const USAGE = 'Usage: node extensions/agents/routine-state.mjs due-employer-queries|mark-employer-queries [--today AAAA-MM-JJ]';

if (isMainModule(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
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
