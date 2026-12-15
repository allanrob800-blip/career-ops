import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cap-session.mjs');
function run(root, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const k of ['CAREER_OPS_TRACKER', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE']) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}
function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'cap-session-'));
  try { mkdirSync(join(root, 'data')); return fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
const T0 = '2026-12-10T08:00:00Z';
const T0_ISO = '2026-12-10T08:00:00.000Z';

test('lock taken then refused to the other', () => withRoot((r) => {
  const a = run(r, ['lock', '--who', 'routine', '--now', T0]);
  assert.equal(a.code, 0);
  assert.deepEqual(a.out, { ok: true, who: 'routine', since: T0_ISO });
  const b = run(r, ['lock', '--who', 'session', '--now', '2026-12-10T08:10:00Z']);
  assert.equal(b.code, 3);
  assert.deepEqual(b.out, { ok: false, held_by: 'routine', since: T0_ISO });
  assert.deepEqual(JSON.parse(readFileSync(join(r, 'data', 'cap-lock.json'), 'utf8')), { schema: 1, held_by: 'routine', since: T0_ISO });
  assert.deepEqual(readdirSync(join(r, 'data')), ['cap-lock.json']);
}));

test('lock expires after 120 min', () => withRoot((r) => {
  run(r, ['lock', '--who', 'routine', '--now', T0]);
  assert.equal(run(r, ['lock', '--who', 'session', '--now', '2026-12-10T09:59:00Z']).code, 3);
  assert.equal(run(r, ['status', '--now', '2026-12-10T09:59:00Z']).out.expired, false);
  assert.deepEqual(run(r, ['status', '--now', '2026-12-10T10:00:00Z']).out, { held_by: 'routine', since: T0_ISO, expired: true });
  const b = run(r, ['lock', '--who', 'session', '--now', '2026-12-10T10:00:00Z']);
  assert.equal(b.code, 0);
  assert.equal(b.out.who, 'session');
}));

test('same holder relocks', () => withRoot((r) => {
  run(r, ['lock', '--who', 'session', '--now', T0]);
  const b = run(r, ['lock', '--who', 'session', '--now', '2026-12-10T08:30:00Z']);
  assert.equal(b.code, 0);
  assert.deepEqual(b.out, { ok: true, who: 'session', since: '2026-12-10T08:30:00.000Z' });
}));

test('unlock by other is a no-op, by holder frees', () => withRoot((r) => {
  run(r, ['lock', '--who', 'routine', '--now', T0]);
  assert.equal(run(r, ['unlock', '--who', 'session']).code, 0);
  assert.equal(run(r, ['status', '--now', T0]).out.held_by, 'routine');
  assert.equal(run(r, ['unlock', '--who', 'routine']).code, 0);
  assert.deepEqual(run(r, ['status', '--now', T0]).out, { held_by: null, since: null, expired: false });
}));

test('status without any lock file', () => withRoot((r) => {
  assert.deepEqual(run(r, ['status', '--now', T0]).out, { held_by: null, since: null, expired: false });
}));

test('quota allows 6 then refuses', () => withRoot((r) => {
  for (let i = 1; i <= 6; i++) assert.deepEqual(run(r, ['quota-take', '--now', T0]).out, { ok: true, used: i, max: 6 });
  const x = run(r, ['quota-take', '--now', T0]);
  assert.equal(x.code, 3);
  assert.deepEqual(x.out, { ok: false, used: 6, max: 6 });
  assert.deepEqual(run(r, ['quota-status', '--now', T0]).out, { used: 6, max: 6, day: '2026-12-10' });
}));

test('quota resets next Paris day', () => withRoot((r) => {
  for (let i = 0; i < 6; i++) run(r, ['quota-take', '--now', '2026-11-27T22:30:00Z']);
  assert.equal(run(r, ['quota-take', '--now', '2026-11-27T22:30:00Z']).code, 3);
  assert.deepEqual(run(r, ['quota-take', '--now', '2026-11-27T23:30:00Z']).out, { ok: true, used: 1, max: 6 });
  assert.equal(JSON.parse(readFileSync(join(r, 'data', 'cap-session.json'), 'utf8')).day, '2026-11-28');
}));

test('damaged files are refused, not overwritten', () => withRoot((r) => {
  writeFileSync(join(r, 'data', 'cap-lock.json'), '{nope');
  writeFileSync(join(r, 'data', 'cap-session.json'), '[]');
  for (const args of [['lock', '--who', 'routine'], ['unlock', '--who', 'routine'], ['status'], ['quota-take'], ['quota-status']]) {
    const x = run(r, args);
    assert.equal(x.code, 1, args.join(' '));
    assert.match(x.err, /cap-(lock|session)\.json/);
  }
  assert.equal(readFileSync(join(r, 'data', 'cap-lock.json'), 'utf8'), '{nope');
  assert.equal(readFileSync(join(r, 'data', 'cap-session.json'), 'utf8'), '[]');
}));

test('bad usage exits 1', () => withRoot((r) => {
  assert.equal(run(r, ['lock']).code, 1);
  assert.equal(run(r, ['lock', '--who', 'x']).code, 1);
  assert.equal(run(r, ['status', '--now', 'hier']).code, 1);
  assert.equal(run(r, ['nope']).code, 1);
}));

test('quota depannage allows 3 then refuses and keeps longs separate', () => withRoot((r) => {
  run(r, ['quota-take', '--now', T0]);
  for (let i = 1; i <= 3; i++) assert.deepEqual(run(r, ['quota-take', '--kind', 'depannage', '--now', T0]).out, { ok: true, used: i, max: 3 });
  const x = run(r, ['quota-take', '--kind', 'depannage', '--now', T0]);
  assert.equal(x.code, 3);
  assert.deepEqual(x.out, { ok: false, used: 3, max: 3 });
  assert.deepEqual(run(r, ['quota-status', '--kind', 'depannage', '--now', T0]).out, { used: 3, max: 3, day: '2026-12-10' });
  assert.deepEqual(run(r, ['quota-status', '--kind', 'longs', '--now', T0]).out, { used: 1, max: 6, day: '2026-12-10' });
  assert.deepEqual(run(r, ['quota-take', '--now', T0]).out, { ok: true, used: 2, max: 6 });
  assert.deepEqual(run(r, ['quota-status', '--kind', 'depannage', '--now', T0]).out, { used: 3, max: 3, day: '2026-12-10' });
  assert.equal(run(r, ['quota-take', '--kind', 'autre']).code, 1);
}));

test('old quota file without depannages counts 0', () => withRoot((r) => {
  writeFileSync(join(r, 'data', 'cap-session.json'), JSON.stringify({ schema: 1, day: '2026-12-10', long_jobs: 4 }));
  assert.deepEqual(run(r, ['quota-status', '--kind', 'depannage', '--now', T0]).out, { used: 0, max: 3, day: '2026-12-10' });
  assert.deepEqual(run(r, ['quota-take', '--kind', 'depannage', '--now', T0]).out, { ok: true, used: 1, max: 3 });
  assert.deepEqual(JSON.parse(readFileSync(join(r, 'data', 'cap-session.json'), 'utf8')), { schema: 1, day: '2026-12-10', long_jobs: 4, depannages: 1 });
}));

test('quota envoi allows 5 then refuses and keeps the other counters', () => withRoot((r) => {
  run(r, ['quota-take', '--now', T0]);
  run(r, ['quota-take', '--kind', 'depannage', '--now', T0]);
  assert.deepEqual(run(r, ['quota-status', '--kind', 'envoi', '--now', T0]).out, { used: 0, max: 5, day: '2026-12-10' });
  for (let i = 1; i <= 5; i++) assert.deepEqual(run(r, ['quota-take', '--kind', 'envoi', '--now', T0]).out, { ok: true, used: i, max: 5 });
  const x = run(r, ['quota-take', '--kind', 'envoi', '--now', T0]);
  assert.equal(x.code, 3);
  assert.deepEqual(x.out, { ok: false, used: 5, max: 5 });
  assert.deepEqual(JSON.parse(readFileSync(join(r, 'data', 'cap-session.json'), 'utf8')), { schema: 1, day: '2026-12-10', long_jobs: 1, depannages: 1, envois: 5 });
  assert.deepEqual(run(r, ['quota-take', '--now', T0]).out, { ok: true, used: 2, max: 6 });
  assert.equal(run(r, ['quota-status', '--kind', 'envoi', '--now', T0]).out.used, 5);
  assert.deepEqual(run(r, ['quota-status', '--kind', 'envoi', '--now', '2026-12-11T08:00:00Z']).out, { used: 0, max: 5, day: '2026-12-11' });
}));

test('old quota file without envois counts 0', () => withRoot((r) => {
  writeFileSync(join(r, 'data', 'cap-session.json'), JSON.stringify({ schema: 1, day: '2026-12-10', long_jobs: 4, depannages: 2 }));
  assert.deepEqual(run(r, ['quota-status', '--kind', 'envoi', '--now', T0]).out, { used: 0, max: 5, day: '2026-12-10' });
  assert.deepEqual(run(r, ['quota-take', '--kind', 'envoi', '--now', T0]).out, { ok: true, used: 1, max: 5 });
  assert.deepEqual(JSON.parse(readFileSync(join(r, 'data', 'cap-session.json'), 'utf8')), { schema: 1, day: '2026-12-10', long_jobs: 4, depannages: 2, envois: 1 });
}));

test('lock --who envoi is refused while the session holds it, and unlock --who envoi releases only its own', () => withRoot((r) => {
  run(r, ['lock', '--who', 'session', '--now', T0]);
  const b = run(r, ['lock', '--who', 'envoi', '--now', '2026-12-10T08:10:00Z']);
  assert.equal(b.code, 3);
  assert.deepEqual(b.out, { ok: false, held_by: 'session', since: T0_ISO });
  assert.equal(run(r, ['unlock', '--who', 'envoi']).code, 0);
  assert.equal(run(r, ['status', '--now', T0]).out.held_by, 'session');
  run(r, ['unlock', '--who', 'session']);
  const c = run(r, ['lock', '--who', 'envoi', '--now', T0]);
  assert.deepEqual(c.out, { ok: true, who: 'envoi', since: T0_ISO });
  assert.equal(run(r, ['lock', '--who', 'routine', '--now', '2026-12-10T08:10:00Z']).out.held_by, 'envoi');
  assert.equal(run(r, ['unlock', '--who', 'session']).code, 0);
  assert.equal(run(r, ['status', '--now', T0]).out.held_by, 'envoi');
  assert.equal(run(r, ['unlock', '--who', 'envoi']).code, 0);
  assert.deepEqual(run(r, ['status', '--now', T0]).out, { held_by: null, since: null, expired: false });
}));
