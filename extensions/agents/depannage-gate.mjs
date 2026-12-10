#!/usr/bin/env node
// Mechanical gate for an automatic merge of a "dépannage" code fix. Reads a git range, never merges; it only creates and removes temporary git worktrees (and prunes).
//   node extensions/agents/depannage-gate.mjs --base <sha> --head <sha> [--repo <dir>] [--no-remote-check] [--revert-of <sha>]
//   → exit 0 {"ok":true,"raisons":[]} | exit 3 {"ok":false,"raisons":[...]} | exit 1 usage or git error
// Allowed zone: extensions/** minus PROTECTED (case-insensitive; any path containing "lock" is protected too, and so is
// every Markdown file under extensions/: the READMEs, procedures, specs and plans the session and the routine follow).
// Refused: a file outside the zone, a protected file, more than 400 changed lines, a --base that is not the
// current origin/main (skipped with --no-remote-check), and in *.test.mjs files:
//  - STATIC tripwire (cheap, fail-closed, easy to fool): a deleted test file; an added line holding .skip .todo .only
//    (with or without "(") or a skip/todo/only key (quoted or shorthand: { skip }, { 'skip': true }, skip: true,);
//    more test(/it(/describe( calls removed than added, counted after stripping comments and string literals.
//  - DYNAMIC guard (the real check, default on, --no-run-tests to skip): every modified *.test.mjs is run with
//    `node --test` at head and at base (each in a temporary detached worktree, see below). Fewer tests at head, more
//    skipped+todo at head, or a run that times out (120 s) or does not report a summary → refused. Both runs happen in
//    temporary detached worktrees of the exact commits (--base and --head, never the --repo working tree), with the
//    repo's node_modules symlinked in, a minimal environment (PATH HOME TZ LANG NODE_PATH only) and the TAP report read
//    from a file (last summary counters only). The head run of those files must have no failure; base failures are
//    allowed. A changed non-test file under a test/ directory (shared helper) re-runs every *.test.mjs of
//    that directory. A timeout kills only the direct child process, not any grandchildren it started.
// Both modes: --base must be an ancestor of --head, else "tête non issue de la base".
// --revert-of <sha> (« Annuler » an auto-merged fix): <sha> must be a full sha, ^[0-9a-f]{40}$ or ^[0-9a-f]{64}$ (else
// exit 1); it must resolve to a commit on the first-parent chain of --base committed in the last 8 days
// (`rev-list --first-parent --since=8.days <base>`: the page offers « Annuler » for 7 days), and
// `git revert --no-commit --no-edit <sha>` in a temporary detached worktree at --base must succeed and give exactly the
// tree of --head. Otherwise the reason "annulation non exacte" is added (exit 3) and every usual check applies. An exact
// revert skips only the checks a revert trips by nature: deleted test, disabled test, fewer test calls (static), fewer
// tests / more skipped+todo than base (dynamic; base is then not run). Zone, protected files, size, the remote check and
// the head run still apply.
// The gate's head run is NOT the full suites: it runs only the modified *.test.mjs files and the test/ directories of
// changed helpers. The full suites are run by the procedure (depannage.md), and a merge needs both.
// The caller must `git fetch origin` before the remote check, and merge only the head that was checked.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, symlinkSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { posix } from 'node:path';
import { isMainModule } from '../../lib/is-main-module.mjs';

export const ZONE = 'extensions/';
export const MAX_LINES = 400;
// Protected paths: an entry ending in "/**" is a directory prefix; "<dir>/**/*<suffix>" is any file under <dir> whose
// name ends in <suffix>; any other entry is an exact path.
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
  // every procedure, README, spec and plan: the routine and the session follow them literally
  'extensions/**/*.md',
  // dependencies of the protected files
  'extensions/agents/select-for-prep.mjs',
  'extensions/agents/lib/**',
  'extensions/dashboard/lib/db-lines.mjs',
  'extensions/dashboard/lib/cap-view.mjs',
  'extensions/dashboard/lib/report-summary.mjs',
];
/** Also protected: any path whose name contains this word (case-insensitive). */
export const PROTECTED_WORD = 'lock';
// Fail-closed: .skip( .todo( .only( (spaces allowed) or an option key skip: todo: only: on an added test line.
const DISABLER = /\.(skip|todo|only)\b|['"]?\b(skip|todo|only)['"]?\s*[:,}]/;
const CALL = /\b(test|it|describe)\s*\(/g;
// Drops string literals, line comments, block-comment fragments and "* ..." comment lines before counting calls.
const stripCode = (l) => l.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '')
  .replace(/\/\*.*$/, '').replace(/^.*\*\//, '').replace(/^\s*\*.*$/, '');
const countCalls = (lines) => lines.reduce((n, l) => n + (stripCode(l).match(CALL) || []).length, 0);

export function isProtected(path) {
  const p = path.toLowerCase();
  if (p.includes(PROTECTED_WORD)) return true;
  return PROTECTED.some((raw) => {
    const e = raw.toLowerCase();
    const deep = e.indexOf('/**/*');
    if (deep >= 0) return p.startsWith(e.slice(0, deep + 1)) && p.endsWith(e.slice(deep + 5));
    return e.endsWith('/**') ? p.startsWith(e.slice(0, -2)) : p === e;
  });
}

/** files: [{path, status, added: string[], removed?: string[], deleted, addedCount}] → {ok, raisons}. Pure, no git.
 *  revert: true (an exact revert, checked by revertIsExact) skips the deleted / disabled / fewer-calls test checks. */
export function checkDiff({ files, revert = false }) {
  const raisons = [];
  let total = 0;
  for (const file of files) {
    const path = posix.normalize(file.path);
    total += (file.addedCount || 0) + (file.deleted || 0);
    if (!path.startsWith(ZONE)) { raisons.push(`fichier hors zone : ${path}`); continue; }
    if (isProtected(path)) { raisons.push(`fichier protégé : ${path}`); continue; }
    if (revert || !path.endsWith('.test.mjs')) continue;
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

const USAGE = 'Usage: node extensions/agents/depannage-gate.mjs --base <sha> --head <sha> [--repo <dir>] [--no-remote-check] [--no-run-tests] [--revert-of <sha>]';
const REF = /^[0-9A-Za-z][0-9A-Za-z._\/-]*$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const RECENT = '--since=8.days';

function parseArgs(argv) {
  const o = { base: null, head: null, repo: process.cwd(), remote: true, runTests: true, revertOf: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-remote-check') o.remote = false;
    else if (a === '--no-run-tests') o.runTests = false;
    else if ((a === '--base' || a === '--head') && REF.test(argv[i + 1] ?? '')) o[a.slice(2)] = argv[++i];
    else if (a === '--repo' && argv[i + 1]) o.repo = argv[++i];
    else if (a === '--revert-of' && SHA.test(argv[i + 1] ?? '')) o.revertOf = argv[++i];
    else return null;
  }
  return o.base && o.head ? o : null;
}

const git = (repo, args) => execFileSync('git', ['-C', repo, '-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/** `merge-base --is-ancestor a b`: true / false; any other git failure (bad ref) throws. */
function isAncestor(repo, a, b) {
  try { git(repo, ['merge-base', '--is-ancestor', a, b]); return true; } catch (e) { if (e.status === 1) return false; throw e; }
}

/** Builds the `files` list for base..head with git (argument arrays, no shell). Renames count as delete + add. */
export function readRange(repo, base, head) {
  const range = [base, head];
  const nameStatus = git(repo, ['diff', '--no-renames', '--name-status', '-z', ...range, '--']).split('\0');
  const files = new Map();
  for (let i = 0; i + 1 < nameStatus.length; i += 2) {
    files.set(nameStatus[i + 1], { path: nameStatus[i + 1], status: nameStatus[i][0], added: [], removed: [], deleted: 0, addedCount: 0 });
  }
  // A typechange (file -> symlink) shows up as two sections in --name-status; the later one wins. Harmless.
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

const RUN_TIMEOUT_MS = 120000;

const GLOB_CHARS = /[*?[\]{}]/;
const ENV_KEYS = ['PATH', 'HOME', 'TZ', 'LANG', 'NODE_PATH'];

/** Runs one test file with the TAP reporter written to a file; returns {tests, skipped, todo, fail, cancelled} or null (timeout, crash, no summary). */
function runTestFile(cwd, file, reportDir) {
  if (GLOB_CHARS.test(file)) return null;
  const env = {};
  for (const k of ENV_KEYS) if (process.env[k] !== undefined) env[k] = process.env[k];
  const dest = join(reportDir, `${randomBytes(6).toString('hex')}.tap`);
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-reporter-destination=${dest}`, '--', file], {
    cwd, env, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'ignore', 'ignore'],
  });
  if (r.error || r.signal) return null;
  let report;
  try { report = readFileSync(dest, 'utf8'); } catch { return null; }
  // Only the final summary counts: the last occurrence of each counter (a test can print "# tests 99" earlier).
  const n = (k) => { const all = [...report.matchAll(new RegExp(`^# ${k} (\\d+)\\s*$`, 'gm'))]; return all.length ? parseInt(all[all.length - 1][1], 10) : null; };
  const c = { tests: n('tests'), skipped: n('skipped'), todo: n('todo'), fail: n('fail'), cancelled: n('cancelled') };
  if (Object.values(c).some((v) => v === null)) return null;
  return c;
}

const testDirOf = (path) => { const i = path.split('/').indexOf('test'); return i < 0 ? null : path.split('/').slice(0, i + 1).join('/'); };

/** Dynamic guard: raisons for the changed tests, comparing a run at base with a run at head, each in a temporary detached worktree.
 *  revert: true (an exact revert) runs head only: it must be runnable and green, with no comparison to base. */
export function dynamicCheck(repo, base, head, files, { revert = false } = {}) {
  const inZone = (f) => f.path.startsWith(ZONE) && !isProtected(f.path);
  const targets = new Set(files.filter((f) => f.status === 'M' && f.path.endsWith('.test.mjs') && inZone(f)).map((f) => f.path));
  const dirs = new Set(files.filter((f) => !f.path.endsWith('.test.mjs') && inZone(f)).map((f) => testDirOf(f.path)).filter(Boolean));
  if (targets.size === 0 && dirs.size === 0) return [];
  const raisons = [];
  const tmp = mkdtempSync(join(tmpdir(), 'depannage-gate-'));
  const trees = [];
  const worktree = (name, rev) => {
    const sha = git(repo, ['rev-parse', '--verify', `${rev}^{commit}`]).trim();
    const dir = join(tmp, name);
    git(repo, ['worktree', 'add', '--detach', dir, sha]);
    trees.push(dir);
    if (existsSync(join(repo, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
    return dir;
  };
  try {
    const baseDir = revert ? null : worktree('base', base);
    const headDir = worktree('head', head);
    for (const d of dirs) {
      for (const p of git(repo, ['ls-tree', '-r', '--name-only', head, '--', `${d}/`]).split('\n')) {
        if (p.endsWith('.test.mjs') && inZone({ path: p })) targets.add(p);
      }
    }
    for (const path of [...targets].sort()) {
      if (!existsSync(join(headDir, path))) continue;
      if (revert) {
        const h = runTestFile(headDir, path, tmp);
        if (!h || h.fail > 0 || h.cancelled > 0) raisons.push(`tests non exécutables : ${path}`);
        continue;
      }
      if (!existsSync(join(baseDir, path))) continue;
      const b = runTestFile(baseDir, path, tmp);
      const h = runTestFile(headDir, path, tmp);
      if (!b || !h || h.fail > 0 || h.cancelled > 0) { raisons.push(`tests non exécutables : ${path}`); continue; }
      if (h.tests < b.tests) raisons.push(`tests en moins : ${path} (${b.tests} → ${h.tests})`);
      if (h.skipped + h.todo > b.skipped + b.todo) raisons.push(`test désactivé : ${path}`);
    }
  } finally {
    for (const dir of trees) { try { git(repo, ['worktree', 'remove', '--force', dir]); } catch { /* removed with tmp below */ } }
    rmSync(tmp, { recursive: true, force: true });
    try { git(repo, ['worktree', 'prune']); } catch { /* ignore */ }
  }
  return raisons;
}

/** true when <sha> is a commit of the last 8 days on base's first-parent chain and `git revert <sha>` applied at base
 *  gives exactly head's tree. sha must match SHA (a full sha, never an option). The revert runs in a temporary detached
 *  worktree, always removed. */
export function revertIsExact(repo, base, head, sha) {
  if (!SHA.test(sha)) return false;
  let commit;
  try {
    commit = git(repo, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]).trim();
  } catch { return false; }
  const baseRev = git(repo, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
  if (!git(repo, ['rev-list', '--first-parent', RECENT, baseRev, '--']).split('\n').includes(commit)) return false;
  const headTree = git(repo, ['rev-parse', '--verify', `${head}^{tree}`]).trim();
  const tmp = mkdtempSync(join(tmpdir(), 'depannage-gate-'));
  const dir = join(tmp, 'revert');
  let added = false;
  try {
    git(repo, ['worktree', 'add', '--detach', dir, baseRev]);
    added = true;
    try { git(dir, ['revert', '--no-commit', '--no-edit', commit]); } catch { return false; }
    return git(dir, ['write-tree']).trim() === headTree;
  } finally {
    if (added) { try { git(repo, ['worktree', 'remove', '--force', dir]); } catch { /* removed with tmp below */ } }
    rmSync(tmp, { recursive: true, force: true });
    try { git(repo, ['worktree', 'prune']); } catch { /* ignore */ }
  }
}

if (isMainModule(import.meta.url)) {
  const o = parseArgs(process.argv.slice(2));
  if (!o) { console.error(USAGE); process.exit(1); }
  try {
    const files = readRange(o.repo, o.base, o.head);
    const onBase = isAncestor(o.repo, o.base, o.head);
    const revert = o.revertOf !== null && revertIsExact(o.repo, o.base, o.head, o.revertOf);
    const result = checkDiff({ files, revert });
    if (o.revertOf !== null && !revert) { result.raisons.unshift('annulation non exacte'); result.ok = false; }
    if (!onBase) { result.raisons.unshift('tête non issue de la base'); result.ok = false; }
    if (o.runTests) {
      for (const r of dynamicCheck(o.repo, o.base, o.head, files, { revert })) if (!result.raisons.includes(r)) result.raisons.push(r);
      result.ok = result.raisons.length === 0;
    }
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
