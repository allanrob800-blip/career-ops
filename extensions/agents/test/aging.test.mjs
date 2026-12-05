import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'aging.mjs');
const TODAY = '2026-12-10';
const row = (n, co, status, date, rep) => `| ${n} | ${date} | ${co} | Chef de projet | 4.2/5 | ${status} | ✅ | [${rep}](reports/${String(rep).padStart(3, '0')}-x.md) | |`;
const report = (n, url) => `# Évaluation\n\n**Date:** 2026-12-01\n**URL:** ${url}\n**Score:** 4.2/5\n**Legitimacy:** High Confidence\n`;
const dossier = (prepared, extra = {}) => ({ state: 'pret', prepared_at: prepared, report_num: 1, ...extra });

function build() {
  const root = mkdtempSync(join(tmpdir(), 'aging-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  const rows = [
    row(1, 'Alpha Test', 'Evaluated', '2026-11-01', 1), // prêt depuis 9 jours, publiée il y a 30 jours
    row(2, 'Beta Test', 'Evaluated', '2026-11-20', 2), // prêt depuis 5 jours, vue seulement
    row(3, 'Gamma Test', 'Evaluated', '2026-12-01', 3), // prêt depuis 3 jours exactement: pas listé
    row(4, 'Delta Test', 'Applied', '2026-11-01', 4), // pas Evaluated
    row(5, 'Epsilon Test', 'Evaluated', '2026-11-01', 5), // validé
    row(6, 'Zeta Test', 'Evaluated', '2026-11-01', 6), // a_verifier
    row(7, 'Eta Test', 'Evaluated', '2026-11-01', 7), // prêt depuis 12 jours, publiée il y a 22 jours
  ];
  writeFileSync(join(root, 'data', 'applications.md'),
    `# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n${rows.join('\n')}\n`);
  for (let n = 1; n <= 7; n++) writeFileSync(join(root, 'reports', `${String(n).padStart(3, '0')}-x.md`), report(n, `https://jobs.exemple.test/offres/${n}`));
  writeFileSync(join(root, 'data', 'scan-history.tsv'),
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at\n'
    + `https://jobs.exemple.test/offres/1\t2026-11-01\tp\tt\tAlpha Test\tadded\tParis\tf1\t2026-11-10\n`
    + `https://jobs.exemple.test/offres/7\t2026-11-01\tp\tt\tEta Test\tadded\tParis\tf7\t2026-11-18\n`
    + `https://jobs.exemple.test/offres/2\t2026-11-20\tp\tt\tBeta Test\tadded\tParis\tf2\t\n`);
  writeFileSync(join(root, 'data', 'dossiers.json'), JSON.stringify({ schema: 1, dossiers: {
    1: dossier('2026-12-01T08:00:00Z'),
    2: dossier('2026-12-05T09:00:00Z'),
    3: dossier('2026-12-07T09:00:00Z'),
    4: dossier('2026-11-01T09:00:00Z'),
    5: dossier('2026-11-01T09:00:00Z', { validated_at: '2026-11-02T09:00:00Z' }),
    6: { ...dossier('2026-11-01T09:00:00Z'), state: 'a_verifier' },
    7: dossier('2026-11-28T23:30:00Z'), // 29 nov 00:30 à Paris: 11 jours
  } }));
  return root;
}

function run(root, args = ['--today', TODAY]) {
  const before = readdirSync(join(root, 'data')).sort().join();
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
  assert.equal(readdirSync(join(root, 'data')).sort().join(), before, 'writes nothing');
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

test('aging: ready over 3 days and postings over 21 days, two separate bases, sorted by days descending', () => {
  const root = build();
  try {
    const { code, out } = run(root);
    assert.equal(code, 0);
    assert.deepEqual(out.ready_over_3_days, [
      { num: 1, company: 'Alpha Test', days: 9 },
      { num: 7, company: 'Eta Test', days: 11 },
      { num: 2, company: 'Beta Test', days: 5 },
    ].sort((a, b) => b.days - a.days));
    // 1: publiée 10 nov → 30 jours ; 7: 18 nov → 22 jours ; 2: aucune date de publication (basis vue) → absent
    assert.deepEqual(out.postings_over_21_days, [
      { num: 1, company: 'Alpha Test', days: 30 },
      { num: 7, company: 'Eta Test', days: 22 },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('aging: nothing to report gives two empty lists', () => {
  const root = mkdtempSync(join(tmpdir(), 'aging-empty-'));
  mkdirSync(join(root, 'data'));
  try {
    assert.deepEqual(run(root).out, { ready_over_3_days: [], postings_over_21_days: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('aging: a bad --today exits 1', () => {
  const root = build();
  try { assert.equal(run(root, ['--today', 'demain']).code, 1); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('aging: a row whose effective verdict is ecarte or a_verifier is not cited; a candidate garde brings it back', () => {
  const root = build();
  try {
    const tri = (verdict, par) => ({ tri: { verdict, par_candidat: par ? { verdict: par, at: '2026-12-02T08:00:00Z' } : null } });
    writeFileSync(join(root, 'data', 'cap-offres.json'), JSON.stringify({ schema: 1, items: {
      1: tri('ecarte', null), 2: tri('a_verifier', null), 7: tri('ecarte', 'garde'),
    } }));
    const { out } = run(root);
    assert.deepEqual(out.ready_over_3_days.map((r) => r.num), [7]);
    assert.deepEqual(out.postings_over_21_days.map((r) => r.num), [7]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
