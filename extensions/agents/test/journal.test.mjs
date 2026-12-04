import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { formatEntry, parseJournal, addEntry, journalIndex, searchJournal, parisStamp } from '../journal.mjs';
import { companySlug } from '../lib/company.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const CLI = 'extensions/agents/journal.mjs';
const tmpRoot = () => mkdtempSync(join(tmpdir(), 'journal-'));
// 2026-11-28 06:52 UTC = 07:52 in Paris (winter time).
const NOW = new Date('2026-11-28T06:52:00Z');

test('companySlug: lower case ASCII words joined by hyphens, accents dropped, null when nothing is left', () => {
  assert.equal(companySlug('Exemple Conseil'), 'exemple-conseil');
  assert.equal(companySlug('Écrin  Santé & Cie'), 'ecrin-sante-cie');
  assert.equal(companySlug('  --Société Test--  '), 'societe-test');
  assert.equal(companySlug('***'), null);
  assert.equal(companySlug(null), null);
});

test('parisStamp: the Europe/Paris day and time of a Date', () => {
  assert.deepEqual(parisStamp(NOW), { day: '2026-11-28', time: '07:52' });
  assert.deepEqual(parisStamp(new Date('2026-07-01T22:30:00Z')), { day: '2026-07-02', time: '00:30' });
});

test('formatEntry: heading with time, writer and title, company links, then the detail', () => {
  const text = formatEntry({ time: '07:52', who: 'routine', title: '3 offres évaluées', companies: ['Société Test', 'Exemple Conseil'], detail: 'Ligne 1\nLigne 2' });
  assert.equal(text, '## 07:52 · routine · 3 offres évaluées\n\nEntreprises : [Société Test](../entreprises/societe-test.md), [Exemple Conseil](../entreprises/exemple-conseil.md)\n\nLigne 1\nLigne 2\n');
});

test('formatEntry: title on one line and bounded, headings in the detail escaped, control characters dropped', () => {
  const text = formatEntry({ time: '08:00', who: 'mac', title: '## Titre\nsur deux lignes', detail: '## Pas un titre\n# Non plus\u0007' });
  const lines = text.split('\n');
  assert.equal(lines[0], '## 08:00 · mac · Titre sur deux lignes');
  assert.ok(lines.includes('\\## Pas un titre'));
  assert.ok(lines.includes('\\# Non plus'));
  assert.doesNotMatch(text, /\u0007/);
  const long = formatEntry({ time: '08:00', who: 'mac', title: 'x'.repeat(500) });
  assert.ok(long.split('\n')[0].length <= '## 08:00 · mac · '.length + 120);
});

test('formatEntry: rejects a bad writer, an empty title, an oversized detail', () => {
  assert.throws(() => formatEntry({ time: '08:00', who: 'Routine du matin', title: 't' }), /who/);
  assert.throws(() => formatEntry({ time: '08:00', who: 'mac', title: '   ' }), /title/);
  assert.throws(() => formatEntry({ time: '08:00', who: 'mac', title: 't', detail: 'x'.repeat(4001) }), /detail/);
});

test('parseJournal: one entry per heading, with its body', () => {
  const text = '# Journal du 2026-11-28\n\n' + formatEntry({ time: '07:52', who: 'routine', title: 'A', detail: 'corps A' })
    + '\n' + formatEntry({ time: '18:10', who: 'mac', title: 'B · avec point médian' });
  const entries = parseJournal(text);
  assert.deepEqual(entries.map((e) => [e.time, e.who, e.title]), [['07:52', 'routine', 'A'], ['18:10', 'mac', 'B · avec point médian']]);
  assert.match(entries[0].body, /corps A/);
});

test('addEntry: creates the day file with its title, then appends', () => {
  const root = tmpRoot();
  try {
    const r1 = addEntry(root, { who: 'routine', title: 'Premier' }, NOW);
    assert.equal(r1.file, 'data/journal/2026-11-28.md');
    addEntry(root, { who: 'mac', title: 'Second' }, new Date('2026-11-28T17:05:00Z'));
    const text = readFileSync(join(root, r1.file), 'utf8');
    assert.ok(text.startsWith('# Journal du 2026-11-28\n'));
    assert.deepEqual(parseJournal(text).map((e) => e.title), ['Premier', 'Second']);
    assert.equal((text.match(/^# Journal/mg) ?? []).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('journalIndex: headings of the last N Paris days, newest day first', () => {
  const root = tmpRoot();
  try {
    addEntry(root, { who: 'routine', title: 'Il y a longtemps' }, new Date('2026-11-20T07:00:00Z'));
    addEntry(root, { who: 'routine', title: 'Hier' }, new Date('2026-11-27T07:00:00Z'));
    addEntry(root, { who: 'conversation', title: "Aujourd'hui" }, NOW);
    const idx = journalIndex(root, { days: 3, today: '2026-11-28' });
    assert.deepEqual(idx.map((e) => [e.day, e.title]), [['2026-11-28', "Aujourd'hui"], ['2026-11-27', 'Hier']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('searchJournal: case and accent insensitive, over titles and bodies', () => {
  const root = tmpRoot();
  try {
    addEntry(root, { who: 'routine', title: 'Dossier prêt', detail: 'Exemplé relancée' }, NOW);
    addEntry(root, { who: 'mac', title: 'Autre chose' }, NOW);
    assert.deepEqual(searchJournal(root, 'EXEMPLE', { days: 30, today: '2026-11-28' }).map((e) => e.title), ['Dossier prêt']);
    assert.deepEqual(searchJournal(root, 'pret', { days: 30, today: '2026-11-28' }).map((e) => e.title), ['Dossier prêt']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const run = (args, root) => spawnSync('node', [CLI, ...args], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root },
});

test('CLI: add, index and search under CAREER_OPS_ROOT; a detail file is read', () => {
  const root = tmpRoot();
  try {
    mkdirSync(join(root, 'tmp'));
    writeFileSync(join(root, 'tmp', 'd.txt'), 'Détail depuis un fichier');
    const add = run(['add', '--who', 'conversation', '--title', 'Journal créé', '--company', 'Société Test', '--detail-file', join(root, 'tmp', 'd.txt')], root);
    assert.equal(add.status, 0, add.stderr);
    const out = JSON.parse(add.stdout);
    assert.match(out.file, /^data\/journal\/\d{4}-\d{2}-\d{2}\.md$/);
    assert.match(readFileSync(join(root, out.file), 'utf8'), /Détail depuis un fichier/);
    const idx = run(['index', '--days', '2'], root);
    assert.equal(idx.status, 0, idx.stderr);
    assert.match(idx.stdout, /· conversation · Journal créé/);
    const json = JSON.parse(run(['index', '--json'], root).stdout);
    assert.equal(json.entries[0].title, 'Journal créé');
    const s = run(['search', 'fichier'], root);
    assert.equal(s.status, 0, s.stderr);
    assert.match(s.stdout, /Journal créé/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: usage error exits 1 and writes nothing', () => {
  const root = tmpRoot();
  try {
    const r = run(['add', '--who', 'mac'], root);
    assert.equal(r.status, 1);
    assert.equal(existsSync(join(root, 'data', 'journal')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: --help and -h print the usage and exit 0, on both scripts', () => {
  for (const cli of [CLI, 'extensions/agents/fiche-entreprise.mjs']) {
    for (const flag of ['--help', '-h']) {
      const r = spawnSync('node', [cli, flag], { cwd: REPO, encoding: 'utf8' });
      assert.equal(r.status, 0, `${cli} ${flag}`);
      assert.match(r.stdout, /^Usage:/m);
    }
  }
});
