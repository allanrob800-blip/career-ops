import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { buildFiche, keepNotes, writeFiches, NOTES_HEADING } from '../fiche-entreprise.mjs';
import { addEntry } from '../journal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const CLI = 'extensions/agents/fiche-entreprise.mjs';

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-24 | Altair Conseil | Chef de projet data | 4.6/5 | Evaluated | ❌ | [1](../reports/001-altair-conseil.md) | Fictional fixture (Camille Test) |
| 2 | 2026-11-25 | Brume Studio | Product Owner | 4.3/5 | Applied | ✅ | [2](../reports/002-brume-studio.md) | Fictional fixture (Camille Test) |
| 3 | 2026-11-26 | Altair Conseil | Analyste | 3.9/5 | SKIP | ❌ | — | Fictional fixture (Camille Test) |
`;

const DOSSIERS = {
  schema: 1,
  dossiers: {
    1: {
      state: 'pret', prepared_at: '2026-11-25T07:40:00Z', report_num: 1,
      cv: { pdf: 'output/001-altair-conseil-cv.pdf', html: 'output/001-altair-conseil-cv.html' },
      letter: { state: 'a_completer', why: null, why_at: null, pdf: null },
      message: 'Bonjour', answers: [], strategy: 'output/001-altair-conseil-strategie.json',
      check: { ok: true, reasons: [] }, retouches: [{ text: 'Raccourcir le profil', at: '2026-11-26T08:00:00Z', done_at: null }],
      validated_at: null,
    },
  },
};

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'fiche-'));
  for (const d of ['data', 'reports', 'interview-prep', 'output']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'data', 'dossiers.json'), JSON.stringify(DOSSIERS));
  writeFileSync(join(root, 'data', 'relances.json'), JSON.stringify({ schema: 1, items: { 2: { text: 'Relance', generated_at: '2026-11-27T07:40:00Z' } } }));
  writeFileSync(join(root, 'data', 'proposals.json'), JSON.stringify({ schema: 1, generated_at: '2026-11-27T07:40:00Z', items: [
    { id: 'p-0123456789abcdef', ref: 2, to_status: 'Interview', evidence: { from: 'rh@brume.example', date: '2026-11-27', subject: 'Entretien', excerpt: 'Disponible mardi ?' } },
  ] }));
  writeFileSync(join(root, 'reports', '001-altair-conseil.md'), '# Altair\n');
  writeFileSync(join(root, 'reports', '002-brume-studio.md'), '# Brume\n');
  writeFileSync(join(root, 'interview-prep', 'brume-studio-product-owner.md'), '# Prep\n');
  writeFileSync(join(root, 'interview-prep', 'story-bank.md'), '# Stories\n');
  return root;
}

test('keepNotes: everything from the Notes heading on, or the default block', () => {
  assert.equal(keepNotes(`# X\n\n${NOTES_HEADING}\n\nContact : Jeanne\n`), `${NOTES_HEADING}\n\nContact : Jeanne\n`);
  assert.match(keepNotes(''), new RegExp(`^${NOTES_HEADING}\\n`));
  assert.match(keepNotes(null), /jamais réécrite/);
});

test('buildFiche: applications, dossier, follow-up, interview prep, journal, then the notes kept as they are', () => {
  const md = buildFiche({
    name: 'Brume Studio', slug: 'brume-studio',
    rows: [{ num: 2, date: '2026-11-25', role: 'Product Owner', score: '4.3/5', status: 'Applied', report: 'reports/002-brume-studio.md' }],
    dossiers: {}, relances: { 2: { generated_at: '2026-11-27T07:40:00Z' } },
    proposals: [{ ref: 2, to_status: 'Interview', evidence: { date: '2026-11-27', subject: 'Entretien' } }],
    prepFiles: ['interview-prep/brume-studio-product-owner.md'],
    journal: [{ day: '2026-11-28', time: '07:52', who: 'routine', title: 'Statut proposé' }],
    notes: `${NOTES_HEADING}\n\nContact : Jeanne\n`,
  });
  assert.ok(md.startsWith('# Brume Studio\n'));
  assert.match(md, /\| 2 \| 2026-11-25 \| Product Owner \| 4\.3\/5 \| Applied \| \[002\]\(\.\.\/\.\.\/reports\/002-brume-studio\.md\) \|/);
  assert.match(md, /## Suivi\n\n- #2 : relance prête \(2026-11-27\)\n- #2 : statut proposé → Interview \(e-mail du 2026-11-27, « Entretien »\)/);
  assert.match(md, /## Entretiens\n\n- \[brume-studio-product-owner\.md\]\(\.\.\/\.\.\/interview-prep\/brume-studio-product-owner\.md\)/);
  assert.match(md, /## Journal\n\n- 2026-11-28 07:52 · routine · Statut proposé \(\[journal\]\(\.\.\/journal\/2026-11-28\.md\)\)/);
  assert.ok(md.endsWith(`${NOTES_HEADING}\n\nContact : Jeanne\n`));
  assert.doesNotMatch(md, /## Dossiers/, 'no dossier section without a dossier');
});

test('buildFiche: a dossier line says its state, validation, CV, letter, strategy and pending retouches', () => {
  const md = buildFiche({
    name: 'Altair Conseil', slug: 'altair-conseil',
    rows: [{ num: 1, date: '2026-11-24', role: 'Chef de projet data', score: '4.6/5', status: 'Evaluated', report: null }],
    dossiers: DOSSIERS.dossiers, relances: {}, proposals: [], prepFiles: [], journal: [], notes: keepNotes(''),
  });
  assert.match(md, /- #1 : prêt \(2026-11-25\), pas encore validé pour envoi ; CV \[PDF\]\(\.\.\/\.\.\/output\/001-altair-conseil-cv\.pdf\) ; lettre en attente de « Pourquoi cette entreprise \? » ; stratégie \[fiche\]\(\.\.\/\.\.\/output\/001-altair-conseil-strategie\.json\)/);
  assert.match(md, /  - retouche demandée : Raccourcir le profil/);
  assert.match(md, /\| 1 \| 2026-11-24 \| Chef de projet data \| 4\.6\/5 \| Evaluated \| — \|/);
});

test('writeFiches: one sheet per company, an index, the notes kept, unchanged files left alone', () => {
  const root = makeRoot();
  try {
    addEntry(root, { who: 'routine', title: 'Dossier prêt', companies: ['Altair Conseil'] }, new Date('2026-11-25T06:40:00Z'));
    addEntry(root, { who: 'mac', title: 'Formulaire Brume Studio rempli' }, new Date('2026-11-25T17:00:00Z'));
    const r1 = writeFiches(root, { today: '2026-11-28' });
    assert.deepEqual(r1.written.sort(), ['data/entreprises/_index.md', 'data/entreprises/altair-conseil.md', 'data/entreprises/brume-studio.md']);
    const altair = readFileSync(join(root, 'data/entreprises/altair-conseil.md'), 'utf8');
    assert.match(altair, /\| 1 \| 2026-11-24 \|/);
    assert.match(altair, /\| 3 \| 2026-11-26 \| Analyste \|/, 'both rows of the company');
    assert.match(altair, /routine · Dossier prêt/);
    assert.doesNotMatch(altair, /Brume/);
    const brume = readFileSync(join(root, 'data/entreprises/brume-studio.md'), 'utf8');
    assert.match(brume, /mac · Formulaire Brume Studio rempli/, 'a journal entry naming the company in its text');
    assert.match(brume, /brume-studio-product-owner\.md/);
    assert.doesNotMatch(brume, /story-bank/);
    const index = readFileSync(join(root, 'data/entreprises/_index.md'), 'utf8');
    assert.match(index, /\| \[Altair Conseil\]\(altair-conseil\.md\) \| 2 \| SKIP \(#3\) \|/);

    const notesFile = join(root, 'data/entreprises/brume-studio.md');
    writeFileSync(notesFile, readFileSync(notesFile, 'utf8').replace(/_\(.*\)_\n$/s, 'Contact : Jeanne, RH\n'));
    const r2 = writeFiches(root, { today: '2026-11-28' });
    assert.deepEqual(r2.written, [], 'nothing changed, nothing written');
    assert.match(readFileSync(notesFile, 'utf8'), /Contact : Jeanne, RH\n$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const run = (args, root) => spawnSync('node', [CLI, ...args], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root },
});

test('CLI: --path prints the sheet path without writing; --company writes one sheet; --all writes them all', () => {
  const root = makeRoot();
  try {
    const p = run(['--path', 'Brume Studio'], root);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(p.stdout.trim(), 'data/entreprises/brume-studio.md');
    assert.equal(existsSync(join(root, 'data/entreprises')), false);
    const one = run(['--company', 'brume studio'], root);
    assert.equal(one.status, 0, one.stderr);
    assert.deepEqual(JSON.parse(one.stdout).written, ['data/entreprises/brume-studio.md']);
    const all = run(['--all'], root);
    assert.equal(all.status, 0, all.stderr);
    assert.ok(JSON.parse(all.stdout).written.includes('data/entreprises/altair-conseil.md'));
    const unknown = run(['--company', 'Inconnue SA'], root);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /not in the tracker/);
    assert.equal(run([], root).status, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an undisclosed employer (Company "?") gets a sheet named after the agency it came through (Via)', () => {
  const root = makeRoot();
  try {
    const tracker = `# Applications Tracker

| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|-----|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-24 | Altair Conseil | — | Chef de projet data | 4.6/5 | Evaluated | ❌ | [1](../reports/001-altair-conseil.md) | Fictional fixture (Camille Test) |
| 7 | 2026-11-29 | ? | Cabinet Nord | Commercial SDR | 4.1/5 | Evaluated | ❌ | — | Fictional fixture (Camille Test) |
`;
    writeFileSync(join(root, 'data', 'applications.md'), tracker);
    addEntry(root, { who: 'routine', title: 'Offre du Cabinet Nord évaluée' }, new Date('2026-11-29T06:40:00Z'));
    const r = writeFiches(root, { today: '2026-11-29' });
    assert.ok(r.written.includes('data/entreprises/via-cabinet-nord.md'), JSON.stringify(r.written));
    const sheet = readFileSync(join(root, 'data/entreprises/via-cabinet-nord.md'), 'utf8');
    assert.ok(sheet.startsWith('# ? (via Cabinet Nord)\n'));
    assert.match(sheet, /\| 7 \| 2026-11-29 \| Commercial SDR \|/);
    assert.match(sheet, /routine · Offre du Cabinet Nord évaluée/, 'journal entries naming the agency');
    const p = run(['--path', '?', '--via', 'Cabinet Nord'], root);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(p.stdout.trim(), 'data/entreprises/via-cabinet-nord.md');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
