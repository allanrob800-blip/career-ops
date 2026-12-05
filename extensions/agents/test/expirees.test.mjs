import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { listExpirees } from '../expirees.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'expirees.mjs');
const TODAY = '2026-12-20';
const row = (num, extra = {}) => ({ num, status: 'Evaluated', company: `Societe ${num}`, url: `https://jobs.exemple.test/${num}`, date: '2026-12-01', ...extra });
const item = (extra = {}) => ({ first_seen_at: null, tri: { verdict: 'garde', par_candidat: null }, doublon_de: null, verifiee_at: null, ...extra });
const list = ({ rows, items = {}, dossiers = {}, today = TODAY }) =>
  listExpirees({ rows, reg: { schema: 1, items }, store: { schema: 1, dossiers }, today }).items;
const nums = (a) => a.map((i) => i.num);

test('a row of 11 days is listed, 9 days is not, exactly 10 is not', () => {
  const out = list({ rows: [row(1, { date: '2026-12-09' }), row(2, { date: '2026-12-11' }), row(3, { date: '2026-12-10' })] });
  assert.deepEqual(out, [{ num: 1, company: 'Societe 1', url: 'https://jobs.exemple.test/1' }]);
});

test('first_seen_at (Paris day) wins over the row date', () => {
  // 2026-12-08T23:30Z is 2026-12-09 in Paris: 11 days
  const a = list({ rows: [row(1, { date: '2026-12-19' })], items: { 1: item({ first_seen_at: '2026-12-08T23:30:00.000Z' }) } });
  assert.deepEqual(nums(a), [1]);
  const b = list({ rows: [row(2, { date: '2026-11-01' })], items: { 2: item({ first_seen_at: '2026-12-15T10:00:00.000Z' }) } });
  assert.deepEqual(b, []);
});

test('a row with no usable date is not listed', () => {
  assert.deepEqual(list({ rows: [row(1, { date: '' }), row(2, { date: 'n/a' })] }), []);
});

test('verifiee_at: 3 days ago no, 8 days ago yes, exactly 7 no, 7 days + 1 yes', () => {
  const at = (d) => `${d}T10:00:00.000Z`;
  const out = list({
    rows: [row(1), row(2), row(3), row(4)],
    items: {
      1: item({ verifiee_at: at('2026-12-17') }), // 3
      2: item({ verifiee_at: at('2026-12-12') }), // 8
      3: item({ verifiee_at: at('2026-12-13') }), // 7
      4: item({ verifiee_at: null }),
    },
  });
  assert.deepEqual(nums(out), [2, 4]);
});

test('only Evaluated rows with verdict garde, a_verifier or none', () => {
  const out = list({
    rows: [row(1), row(2), row(3), row(4), row(5, { status: 'Applied' }), row(6)],
    items: {
      1: item(), 2: item({ tri: { verdict: 'a_verifier' } }), 3: item({ tri: { verdict: 'ecarte' } }),
      4: item({ tri: { verdict: 'garde', par_candidat: { verdict: 'ecarte', at: '2026-12-02T00:00:00.000Z' } } }),
    },
  });
  assert.deepEqual(nums(out), [1, 2, 6]);
});

test('a validated dossier excludes the row, an unvalidated one does not', () => {
  const out = list({
    rows: [row(1), row(2), row(3)],
    dossiers: { 1: { state: 'pret', validated_at: '2026-12-05T08:00:00Z' }, 2: { state: 'pret', validated_at: null } },
  });
  assert.deepEqual(nums(out), [2, 3]);
});

test('only https URLs; sorted by number', () => {
  const out = list({ rows: [row(9), row(4, { url: 'http://x.test/4' }), row(5, { url: null }), row(2), row(7, { url: 'javascript:alert(1)' })] });
  assert.deepEqual(nums(out), [2, 9]);
});

test('a URL with whitespace or a control character is not listed', () => {
  const out = list({ rows: [row(1, { url: 'https://x.test/a b' }), row(2, { url: 'https://x.test/a\tb' }), row(3, { url: 'https://x.test/a\u0007' }), row(4)] });
  assert.deepEqual(nums(out), [4]);
});

function build() {
  const root = mkdtempSync(join(tmpdir(), 'expirees-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const r = (n, co, status, date) => `| ${n} | ${date} | ${co} | Chef de projet | 4.2/5 | ${status} | ✅ | [${n}](reports/00${n}-x.md) | |`;
  writeFileSync(join(root, 'data', 'applications.md'),
    `# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n${[
      r(1, 'Alpha Test', 'Evaluated', '2026-12-01'), r(2, 'Beta Test', 'Evaluated', '2026-12-15'), r(3, 'Gamma Test', 'Applied', '2026-12-01'),
    ].join('\n')}\n`);
  for (const n of [1, 2, 3]) writeFileSync(join(root, 'reports', `00${n}-x.md`), `# E\n\n**Date:** 2026-12-01\n**URL:** https://jobs.exemple.test/offres/${n}\n**Score:** 4.2/5\n**Legitimacy:** High Confidence\n`);
  return root;
}
const run = (root, args) => {
  const before = readdirSync(join(root, 'data')).sort().join();
  const res = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
  assert.equal(readdirSync(join(root, 'data')).sort().join(), before, 'writes nothing');
  return res;
};

test('CLI list prints the due rows and writes nothing', () => {
  const root = build();
  try {
    const res = run(root, ['list', '--today', TODAY]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), { items: [{ num: 1, company: 'Alpha Test', url: 'https://jobs.exemple.test/offres/1' }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: unknown subcommand, bad --today and unreadable dossiers exit 1 on stderr', () => {
  const root = build();
  try {
    for (const args of [[], ['voir'], ['list', '--today', '2026-13-40'], ['list', '--today']]) {
      const res = run(root, args);
      assert.equal(res.status, 1, args.join(' '));
      assert.match(res.stderr, /Usage/);
      assert.equal(res.stdout, '');
    }
    writeFileSync(join(root, 'data', 'dossiers.json'), '{ not json');
    const res = run(root, ['list', '--today', TODAY]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /dossiers/);
    assert.equal(res.stdout, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI list --urls-file writes the listed URLs one per line, never through argv; bad path value exits 1', () => {
  const root = build();
  const file = join(root, 'urls.txt');
  try {
    const res = run(root, ['list', '--today', TODAY, '--urls-file', file]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), { items: [{ num: 1, company: 'Alpha Test', url: 'https://jobs.exemple.test/offres/1' }] });
    assert.equal(readFileSync(file, 'utf8'), 'https://jobs.exemple.test/offres/1\n');
    const none = join(root, 'none.txt');
    assert.equal(run(root, ['list', '--today', '2026-12-02', '--urls-file', none]).status, 0);
    assert.equal(readFileSync(none, 'utf8'), '', 'nothing due: an empty file');
    const bad = run(root, ['list', '--urls-file']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Usage/);
    assert.equal(existsSync(join(root, 'data', 'urls.txt')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
