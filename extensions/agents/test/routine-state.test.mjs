import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'routine-state.mjs');
// 2026-12-07 is a Monday, 2026-12-08 a Tuesday.
function run(root, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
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
