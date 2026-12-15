#!/usr/bin/env node
// Shared lock and daily quota between the "Cap" session and the morning routine. Never runs git: the caller commits and pushes.
//   node extensions/agents/cap-session.mjs lock --who routine|session [--now ISO]  → exit 0 {"ok":true,"who","since"} | exit 3 {"ok":false,"held_by","since"}
//   node extensions/agents/cap-session.mjs unlock --who routine|session            → exit 0 (no-op when the other holds it)
//   node extensions/agents/cap-session.mjs status [--now ISO]                      → {"held_by","since","expired"}
//   node extensions/agents/cap-session.mjs quota-take [--kind longs|depannage|envoi] [--now ISO]   → exit 0 {"ok":true,"used","max"} | exit 3 {"ok":false,"used","max"}
//   node extensions/agents/cap-session.mjs quota-status [--kind longs|depannage|envoi] [--now ISO] → {"used","max","day"}
// data/cap-lock.json = {schema:1, held_by, since}; data/cap-session.json = {schema:1, day:'AAAA-MM-JJ', long_jobs:n, depannages?:n, envois?:n}.
// Quotas per Paris day: longs 6 (default kind), depannage 3, envoi 5. A file without `depannages` or `envois` counts 0.
// The lock expires 120 min after `since`. The quotas are per Europe/Paris day: 6 long jobs, 3 dépannages, 5 envois. A damaged file is refused (exit 1), never overwritten.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { parisDay } from './select-for-prep.mjs';

const SCHEMA = 1;
export const LOCK_MINUTES = 120;
export const QUOTA_MAX = 6;
export const DEPANNAGE_MAX = 3;
export const ENVOI_MAX = 5;
const KINDS = {
  longs: { field: 'long_jobs', max: QUOTA_MAX },
  depannage: { field: 'depannages', max: DEPANNAGE_MAX },
  envoi: { field: 'envois', max: ENVOI_MAX },
};
const WHO = ['routine', 'session', 'envoi'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validTime = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));

export const lockPath = (root) => join(root, 'data', 'cap-lock.json');
export const quotaPath = (root) => join(root, 'data', 'cap-session.json');

function writeAtomic(file, doc) {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Parsed file, or null when absent. Throws when present but unreadable or invalid per `valid`. */
function readJson(file, valid) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  const doc = JSON.parse(text);
  if (!valid(doc)) throw new Error('unexpected content');
  return doc;
}

const validLock = (d) => isObj(d) && d.schema === SCHEMA && (d.held_by === null || WHO.includes(d.held_by)) && (d.held_by === null || validTime(d.since));
const validQuota = (d) => isObj(d) && d.schema === SCHEMA && /^\d{4}-\d{2}-\d{2}$/.test(d.day) && Number.isInteger(d.long_jobs) && d.long_jobs >= 0
  && (d.depannages === undefined || (Number.isInteger(d.depannages) && d.depannages >= 0))
  && (d.envois === undefined || (Number.isInteger(d.envois) && d.envois >= 0));

/** Current lock state at `now` (a Date): { held_by, since, expired }. An expired lock still reports its holder. */
export function lockStatus(root, now) {
  const doc = readJson(lockPath(root), validLock);
  if (!doc || doc.held_by === null) return { held_by: null, since: null, expired: false };
  return { held_by: doc.held_by, since: doc.since, expired: now.getTime() - Date.parse(doc.since) >= LOCK_MINUTES * 60000 };
}

export function takeLock(root, who, now) {
  const cur = lockStatus(root, now);
  if (cur.held_by !== null && cur.held_by !== who && !cur.expired) return { ok: false, held_by: cur.held_by, since: cur.since };
  const since = now.toISOString();
  writeAtomic(lockPath(root), { schema: SCHEMA, held_by: who, since });
  return { ok: true, who, since };
}

export function releaseLock(root, who) {
  const doc = readJson(lockPath(root), validLock);
  if (!doc || doc.held_by !== who) return;
  writeAtomic(lockPath(root), { schema: SCHEMA, held_by: null, since: null });
}

/** { day, used } for the Paris day of `now` and a kind (longs|depannage); a stored count from another day, or a missing field, reads as 0. */
export function quotaStatus(root, now, kind = 'longs') {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`unknown quota kind: ${kind}`);
  const day = parisDay(now);
  const doc = readJson(quotaPath(root), validQuota);
  return { day, used: doc && doc.day === day ? (doc[KINDS[kind].field] ?? 0) : 0 };
}

export function takeQuota(root, now, kind = 'longs') {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`unknown quota kind: ${kind}`);
  const { field, max } = KINDS[kind];
  const day = parisDay(now);
  const doc = readJson(quotaPath(root), validQuota);
  const same = doc && doc.day === day ? doc : { long_jobs: 0 };
  const used = same[field] ?? 0;
  if (used >= max) return { ok: false, used, max };
  const next = { schema: SCHEMA, day, long_jobs: same.long_jobs, ...(same.depannages !== undefined ? { depannages: same.depannages } : {}), ...(same.envois !== undefined ? { envois: same.envois } : {}), [field]: used + 1 };
  writeAtomic(quotaPath(root), next);
  return { ok: true, used: used + 1, max };
}

const USAGE = 'Usage: node extensions/agents/cap-session.mjs lock|unlock --who routine|session|envoi [--now ISO] | status [--now ISO] | quota-take [--kind longs|depannage|envoi] [--now ISO] | quota-status [--kind longs|depannage|envoi] [--now ISO]';

if (isMainModule(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  let who = null;
  let kind = 'longs';
  let now = new Date();
  let ok = ['lock', 'unlock', 'status', 'quota-take', 'quota-status'].includes(cmd);
  for (let i = 0; i < rest.length && ok; i++) {
    if (rest[i] === '--who' && WHO.includes(rest[i + 1])) who = rest[++i];
    else if (rest[i] === '--kind' && cmd.startsWith('quota') && Object.hasOwn(KINDS, rest[i + 1])) kind = rest[++i];
    else if (rest[i] === '--now' && validTime(rest[i + 1])) now = new Date(rest[++i]);
    else ok = false;
  }
  if (ok && (cmd === 'lock' || cmd === 'unlock') && who === null) ok = false;
  if (!ok) {
    console.error(USAGE);
    process.exit(1);
  }
  const out = (o, code = 0) => {
    process.stdout.write(`${JSON.stringify(o)}\n`);
    process.exit(code);
  };
  const root = getCareerOpsRoot();
  const file = cmd.startsWith('quota') ? 'data/cap-session.json' : 'data/cap-lock.json';
  try {
    if (cmd === 'lock') { const r = takeLock(root, who, now); out(r, r.ok ? 0 : 3); }
    else if (cmd === 'unlock') { releaseLock(root, who); out({ ok: true }); }
    else if (cmd === 'status') out(lockStatus(root, now));
    else if (cmd === 'quota-take') { const r = takeQuota(root, now, kind); out(r, r.ok ? 0 : 3); }
    else { const q = quotaStatus(root, now, kind); out({ used: q.used, max: KINDS[kind].max, day: q.day }); }
  } catch (e) {
    console.error(`cannot use ${file}: ${e.message} (file left untouched)`);
    process.exit(1);
  }
}
