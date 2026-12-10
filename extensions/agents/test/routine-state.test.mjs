import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readRunStatus, writeRunStatus } from '../routine-state.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'routine-state.mjs');
// 2026-12-07 is a Monday, 2026-12-08 a Tuesday.
function run(root, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const k of ['CAREER_OPS_TRACKER', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE']) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}
function withRoot(state, fn) {
  const root = mkdtempSync(join(tmpdir(), 'routine-state-'));
  try {
    mkdirSync(join(root, 'data'));
    if (state !== null) writeFileSync(join(root, 'data', 'routine-state.json'), state);
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const st = (d) => JSON.stringify({ schema: 1, employer_queries_last_run: d });

test('due-employer-queries: Monday is always due', () => withRoot(st('2026-12-07'), (r) => {
  assert.deepEqual(run(r, ['due-employer-queries', '--today', '2026-12-07']).out, { due: true, last_run: '2026-12-07' });
}));
test('due-employer-queries: Tuesday, last run the day before: not due', () => withRoot(st('2026-12-07'), (r) => {
  assert.deepEqual(run(r, ['due-employer-queries', '--today', '2026-12-08']).out, { due: false, last_run: '2026-12-07' });
}));
test('due-employer-queries: exactly 7 days is not due, 8 days is due', () => withRoot(st('2026-12-01'), (r) => {
  assert.equal(run(r, ['due-employer-queries', '--today', '2026-12-08']).out.due, false);
  assert.equal(run(r, ['due-employer-queries', '--today', '2026-12-09']).out.due, true);
}));
test('due-employer-queries: absent, invalid or unparsable state is due', () => {
  withRoot(null, (r) => assert.deepEqual(run(r, ['due-employer-queries', '--today', '2026-12-08']).out, { due: true, last_run: null }));
  for (const c of ['{nope', '[]', st(null), st('hier'), st('2026-02-30'), '{"schema":2,"employer_queries_last_run":"2026-12-07"}']) {
    withRoot(c, (r) => assert.equal(run(r, ['due-employer-queries', '--today', '2026-12-08']).out.due, true, c));
  }
});
test('mark-employer-queries writes the date atomically (no temp file left)', () => withRoot(null, (r) => {
  const res = run(r, ['mark-employer-queries', '--today', '2026-12-08']);
  assert.equal(res.code, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(r, 'data', 'routine-state.json'), 'utf8')), { schema: 1, employer_queries_last_run: '2026-12-08' });
  assert.deepEqual(readdirSync(join(r, 'data')), ['routine-state.json']);
  assert.deepEqual(run(r, ['due-employer-queries', '--today', '2026-12-09']).out, { due: false, last_run: '2026-12-08' });
}));
test('bad arguments exit 1', () => withRoot(null, (r) => {
  assert.equal(run(r, ['nope']).code, 1);
  assert.equal(run(r, ['due-employer-queries', '--today', 'demain']).code, 1);
}));
test('mark-employer-queries: an unwritable data path exits 1 with one stderr line and no stack', () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-state-'));
  try {
    writeFileSync(join(root, 'data'), 'not a directory');
    const res = run(root, ['mark-employer-queries', '--today', '2026-12-08']);
    assert.equal(res.code, 1);
    assert.match(res.err, /^cannot write data\/routine-state\.json: .+\n$/);
    assert.doesNotMatch(res.err, /\n\s+at /);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const readDoc = (r) => JSON.parse(readFileSync(join(r, 'data', 'routine-state.json'), 'utf8'));

test('mark-run then mark-employer-queries keep both fields', () => withRoot(null, (r) => {
  const a = run(r, ['mark-run', '--at', '2026-12-08T05:00:00.000Z', '--echec', 'Indeed|limite de débit']);
  assert.equal(a.code, 0);
  assert.deepEqual(a.out, { ok: true, last_run: { at: '2026-12-08T05:00:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }] } });
  assert.equal(run(r, ['mark-employer-queries', '--today', '2026-12-08']).code, 0);
  assert.deepEqual(readDoc(r), { schema: 1, employer_queries_last_run: '2026-12-08', last_run: a.out.last_run });
  assert.deepEqual(readRunStatus(r), a.out.last_run);
  // and the other way round
  run(r, ['mark-run', '--at', '2026-12-09T05:00:00.000Z']);
  assert.equal(readDoc(r).employer_queries_last_run, '2026-12-08');
  assert.deepEqual(readRunStatus(r), { at: '2026-12-09T05:00:00.000Z', echecs: [] });
}));
test('mark-run: no --at defaults to now, several --echec, split on the first |', () => withRoot(null, (r) => {
  const res = run(r, ['mark-run', '--echec', ' A | b|c ', '--echec', 'X|Y']);
  assert.equal(res.code, 0);
  assert.ok(Math.abs(Date.parse(res.out.last_run.at) - Date.now()) < 60000);
  assert.deepEqual(res.out.last_run.echecs, [{ etape: 'A', cause: 'b|c' }, { etape: 'X', cause: 'Y' }]);
}));
test('mark-run: bad arguments exit 1', () => withRoot(null, (r) => {
  for (const a of [['--echec', 'sans-barre'], ['--echec', '|cause'], ['--echec', 'etape|  '], ['--echec', `${'x'.repeat(121)}|c`],
    ['--echec', 'a|b\u0007c'], ['--at', 'hier'], ['--echec'], ['--bidon']]) {
    assert.equal(run(r, ['mark-run', ...a]).code, 1, a.join(' '));
  }
  assert.equal(run(r, ['mark-run', '--echec', `${'x'.repeat(120)}|${'y'.repeat(120)}`]).code, 0);
}));
test('readRunStatus: null without last_run or when malformed; invalid echecs dropped', () => {
  const rd = (c) => withRoot(c, (r) => readRunStatus(r));
  assert.equal(rd(null), null);
  assert.equal(rd(st('2026-12-08')), null);
  assert.equal(rd('{nope'), null);
  assert.equal(rd(JSON.stringify({ schema: 1, last_run: { at: 'hier', echecs: [] } })), null);
  assert.equal(rd(JSON.stringify({ schema: 1, last_run: { at: '2026-12-08T05:00:00Z', echecs: 'x' } })), null);
  assert.deepEqual(rd(JSON.stringify({ schema: 1, last_run: { at: '2026-12-08T05:00:00Z', echecs: [{ etape: 'a', cause: 'b' }, { etape: 'a' }, null, { etape: 3, cause: 'c' }] } })),
    { at: '2026-12-08T05:00:00Z', echecs: [{ etape: 'a', cause: 'b' }] });
});
test('writeRunStatus keeps employer_queries_last_run', () => withRoot(st('2026-12-01'), (r) => {
  writeRunStatus(r, { at: '2026-12-08T05:00:00.000Z', echecs: [] });
  assert.equal(readDoc(r).employer_queries_last_run, '2026-12-01');
  assert.deepEqual(readDoc(r).last_run, { at: '2026-12-08T05:00:00.000Z', echecs: [] });
}));
