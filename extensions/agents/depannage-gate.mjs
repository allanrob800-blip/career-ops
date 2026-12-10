#!/usr/bin/env node
// Mechanical gate for an automatic merge of a "dépannage" code fix. Reads a git range, never writes, never merges.
//   node extensions/agents/depannage-gate.mjs --base <sha> --head <sha> [--repo <dir>] [--no-remote-check]
//   → exit 0 {"ok":true,"raisons":[]} | exit 3 {"ok":false,"raisons":[...]} | exit 1 usage or git error
// Allowed zone: extensions/** minus PROTECTED. Refused: a file outside the zone, a protected file, a deleted test,
// a disabled test (added line with .skip( .todo( .only( { skip { todo in *.test.mjs), more than 400 changed lines,
// and a --base that is not the current origin/main (skipped with --no-remote-check).
// The caller must `git fetch origin` before the remote check, and merge only the head that was checked.
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { isMainModule } from '../../lib/is-main-module.mjs';

export const ZONE = 'extensions/';
export const MAX_LINES = 400;
/** Protected paths: an entry ending in "/**" is a directory prefix, any other entry is an exact path. */
export const PROTECTED = [
  'AGENTS.md',
  'CLAUDE.md',
  'DATA_CONTRACT.md',
  'modes/**',
  '.claude/agents/**',
  'extensions/agents/cap-session.md',
  'extensions/agents/depannage.md',
  'extensions/dashboard/apply-requests.mjs',
  'extensions/dashboard/page/js/wake.js',
  'extensions/agents/depannage-gate.mjs',
  'extensions/agents/test/depannage-gate.test.mjs',
  'extensions/agents/cap-session.mjs',
  // dependencies of the protected files
  'extensions/agents/select-for-prep.mjs',
  'extensions/agents/lib/**',
  'extensions/dashboard/lib/db-lines.mjs',
  'extensions/dashboard/lib/cap-view.mjs',
];
/** Also protected: any path whose name contains this word (case-insensitive). */
export const PROTECTED_WORD = 'lock';
// Fail-closed: .skip( .todo( .only( (spaces allowed) or an option key skip: todo: only: on an added test line.
const DISABLER = /\.(skip|todo|only)\s*\(|\b(skip|todo|only)\s*:/;
const CALL = /\b(test|it|describe)\s*\(/g;
const countCalls = (lines) => lines.reduce((n, l) => n + (l.match(CALL) || []).length, 0);

export function isProtected(path) {
  const p = path.toLowerCase();
  if (p.includes(PROTECTED_WORD)) return true;
  return PROTECTED.some((raw) => {
    const e = raw.toLowerCase();
    return e.endsWith('/**') ? p.startsWith(e.slice(0, -2)) : p === e;
  });
}

/** files: [{path, status, added: string[], removed?: string[], deleted, addedCount}] → {ok, raisons}. Pure, no git. */
export function checkDiff({ files }) {
  const raisons = [];
  let total = 0;
  for (const file of files) {
    const path = posix.normalize(file.path);
    total += (file.addedCount || 0) + (file.deleted || 0);
    if (!path.startsWith(ZONE)) { raisons.push(`fichier hors zone : ${path}`); continue; }
    if (isProtected(path)) { raisons.push(`fichier protégé : ${path}`); continue; }
    if (!path.endsWith('.test.mjs')) continue;
    if (file.status === 'D') raisons.push(`test supprimé : ${path}`);
    else {
      const added = file.added || [];
      if (added.some((l) => DISABLER.test(l))) raisons.push(`test désactivé : ${path}`);
      else if (countCalls(file.removed || []) > countCalls(added)) raisons.push(`test supprimé : ${path}`);
    }
  }
  if (total > MAX_LINES) raisons.push(`diff trop long : ${total} lignes`);
  return { ok: raisons.length === 0, raisons };
}

const USAGE = 'Usage: node extensions/agents/depannage-gate.mjs --base <sha> --head <sha> [--repo <dir>] [--no-remote-check]';
const REF = /^[0-9A-Za-z][0-9A-Za-z._\/-]*$/;

function parseArgs(argv) {
  const o = { base: null, head: null, repo: process.cwd(), remote: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-remote-check') o.remote = false;
    else if ((a === '--base' || a === '--head') && REF.test(argv[i + 1] ?? '')) o[a.slice(2)] = argv[++i];
    else if (a === '--repo' && argv[i + 1]) o.repo = argv[++i];
    else return null;
  }
  return o.base && o.head ? o : null;
}

const git = (repo, args) => execFileSync('git', ['-C', repo, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/** Builds the `files` list for base..head with git (argument arrays, no shell). Renames count as delete + add. */
export function readRange(repo, base, head) {
  const range = [base, head];
  const nameStatus = git(repo, ['diff', '--no-renames', '--name-status', '-z', ...range, '--']).split('\0');
  const files = new Map();
  for (let i = 0; i + 1 < nameStatus.length; i += 2) {
    files.set(nameStatus[i + 1], { path: nameStatus[i + 1], status: nameStatus[i][0], added: [], removed: [], deleted: 0, addedCount: 0 });
  }
  const numstat = git(repo, ['diff', '--no-renames', '--numstat', '-z', ...range, '--']).split('\0').filter(Boolean);
  for (const rec of numstat) {
    const [a, d, ...p] = rec.split('\t');
    const file = files.get(p.join('\t'));
    if (!file) continue;
    file.addedCount = /^\d+$/.test(a) ? parseInt(a, 10) : 0;
    file.deleted = /^\d+$/.test(d) ? parseInt(d, 10) : 0;
  }
  for (const file of files.values()) {
    if (file.status === 'D' || !file.path.endsWith('.test.mjs')) continue;
    // Single-file diff: everything before the first @@ is the file header; after it every +/- line is content.
    let inHunk = false;
    for (const l of git(repo, ['diff', '--no-renames', '-U0', ...range, '--', file.path]).split('\n')) {
      if (l.startsWith('@@')) inHunk = true;
      else if (!inHunk) continue;
      else if (l.startsWith('+')) file.added.push(l.slice(1));
      else if (l.startsWith('-')) file.removed.push(l.slice(1));
    }
  }
  return [...files.values()];
}

if (isMainModule(import.meta.url)) {
  const o = parseArgs(process.argv.slice(2));
  if (!o) { console.error(USAGE); process.exit(1); }
  try {
    const result = checkDiff({ files: readRange(o.repo, o.base, o.head) });
    if (o.remote) {
      const baseSha = git(o.repo, ['rev-parse', '--verify', `${o.base}^{commit}`]).trim();
      const remote = git(o.repo, ['rev-parse', '--verify', 'origin/main^{commit}']).trim();
      if (baseSha !== remote) { result.raisons.push('base différente de origin/main'); result.ok = false; }
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 3);
  } catch (e) {
    console.error(`depannage-gate: ${String(e.stderr || e.message).trim()}`);
    process.exit(1);
  }
}
