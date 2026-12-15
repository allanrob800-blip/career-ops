import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, buildKit, loadMatch, parseCvAssets } from '../lib/snapshot.mjs';
import { loadFixtureInput } from './helpers.mjs';

const STATES = ['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP'];
const NOW = new Date('2026-11-27T10:00:00Z');

test('buildSnapshot on fixtures', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.equal(s.schema, 1);
  assert.equal(s.generation, NOW.toISOString());
  assert.equal(s.apps.length, 8);
  assert.equal(s.profile.first_name, 'Camille');
  assert.ok(s.apps.every((a) => STATES.includes(a.status)));
  assert.equal(s.offers.length, 3);
  assert.equal(s.timeline.length, 180);
  assert.ok(s.companies.find((c) => c.norm === 'acme'));
  assert.equal(s.apps.find((a) => a.num === 3).applied_on, '2026-11-24');
});

test('fixture facts used by later tasks', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  const week = s.apps.filter((a) => a.applied_on >= '2026-11-23' && a.applied_on <= '2026-11-29');
  assert.equal(week.length, 3);
  assert.equal(s.apps.find((a) => a.num === 1).url, 'https://jobs.acme.fr/offres/product-manager-42');
  assert.equal(s.apps.find((a) => a.num === 1).report_num, 1);
  assert.ok(s.apps.some((a) => a.company === '<img src=x onerror=alert(1)>'));
  assert.deepEqual(s.offers.map((o) => o.company), [null, 'Société', 'Evil Corp']);
  assert.equal(s.offers[2].url, 'javascript:alert(1)');
  assert.ok(s.companies.find((c) => c.norm === 'acme').domains.includes('acme.fr'));
  assert.ok(s.followups_due.length >= 1);
  assert.ok(s.followups_due.every((f) => ['overdue', 'urgent'].includes(f.urgency)));
  assert.ok(s.followups_due.find((f) => f.num === 2 && f.urgency === 'overdue'));
  assert.equal(s.timeline.at(-1).date, '2026-11-27');
  assert.equal(s.reports[0].score, 4.2);
});

test('urgency depends on input.now, not the wall clock', () => {
  const early = buildSnapshot(loadFixtureInput(new Date('2026-11-12T10:00:00Z')));
  assert.equal(early.followups_due.find((f) => f.num === 2), undefined);
});

test('buildSnapshot on empty inputs', () => {
  const s = buildSnapshot({ trackerContent: '', statusLogContent: '', followupsContent: '',
    pipelineContent: '', reports: [], profileYaml: '', now: NOW });
  assert.deepEqual([s.apps, s.offers, s.followups_due, s.reports], [[], [], [], []]);
  assert.equal(s.profile.first_name, null);
  assert.equal(s.timeline.length, 180);
});

test('loadMatch returns CapMatch', () => {
  assert.equal(loadMatch().normalizeCompany('Cobalt SAS'), 'cobalt');
});

test('applied_on falls back to the row date when no status-log entry exists', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.equal(s.apps.find((a) => a.num === 4).applied_on, '2026-11-25');
});

test('rows with a non-canonical status are dropped', () => {
  const input = loadFixtureInput(NOW);
  input.trackerContent += '| 9 | 2026-11-26 | Weird Co | Role | 3.0/5 | Bogusstate | ❌ | — | x |\n';
  const s = buildSnapshot(input);
  assert.equal(s.apps.find((a) => a.num === 9), undefined);
  assert.equal(s.apps.length, 8);
  assert.ok(s.apps.every((a) => STATES.includes(a.status)));
});

// ---- I4: domain watches never target a job board ----
const TRACKER_URL = (rows) => `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |
|---|------|---------|------|-------|--------|-----|--------|-------|-----|
${rows.map((r, i) => `| ${i + 1} | 2026-11-20 | ${r[0]} | Role | 4.0/5 | Applied | ❌ | — | Fictional | ${r[1]} |`).join('\n')}
`;

test('company domains: aggregators, the extended job-board list and shared domains are dropped', () => {
  const input = { trackerContent: TRACKER_URL([
    ['Hotel Exemple', 'https://www.apec.fr/candidat/offre/123'],
    ['Iris Exemple', 'https://iris.wd3.myworkdayjobs.com/fr/job/42'],
    ['Juno Exemple', 'https://jobs.welcomekit.co/juno/x'],
    ['Kilo Exemple', 'https://www.simplyhired.com/job/abc'],
    ['Lima Exemple', 'https://www.glassdoor.fr/job-listing/x'],
    ['Mike Exemple', 'https://careers.groupe-commun.test/offre/1'],
    ['November Exemple', 'https://jobs.groupe-commun.test/offre/2'],
    ['Oscar Exemple', 'https://careers.oscar-exemple.test/role/7'],
  ]), statusLogContent: '', followupsContent: '', pipelineContent: '', reports: [], profileYaml: '', now: NOW };
  const s = buildSnapshot(input);
  const doms = Object.fromEntries(s.companies.map((c) => [c.name, c.domains]));
  assert.deepEqual(doms['Hotel Exemple'], []);
  assert.deepEqual(doms['Iris Exemple'], []);
  assert.deepEqual(doms['Juno Exemple'], []);
  assert.deepEqual(doms['Kilo Exemple'], []); // career-ops' own aggregator list (url-key.mjs)
  assert.deepEqual(doms['Lima Exemple'], []);
  assert.deepEqual(doms['Mike Exemple'], []); // one domain for two companies: neither gets it
  assert.deepEqual(doms['November Exemple'], []);
  assert.deepEqual(doms['Oscar Exemple'], ['oscar-exemple.test']);
});

test('the fixture keeps its own employer domain', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.deepEqual(s.companies.find((c) => c.norm === 'acme').domains, ['acme.fr']);
});

// ---- M1: a report linked only from Notes still attaches to its row ----
test('a report linked only from the Notes cell attaches to its row', () => {
  const input = loadFixtureInput(NOW);
  input.trackerContent = input.trackerContent.replace(
    '| 1 | 2026-11-20 | Acme | Product Manager | 4.2/5 | Evaluated | ✅ | [1](reports/001-acme-pm.md) | Fictional fixture |',
    '| 1 | 2026-11-20 | Acme | Product Manager | 4.2/5 | Evaluated | ✅ | — | Fictional fixture, see [1](reports/001-acme-pm.md) |');
  assert.match(input.trackerContent, /see \[1\]/);
  const a = buildSnapshot(input).apps.find((x) => x.num === 1);
  assert.equal(a.report_num, 1);
  assert.equal(a.url, 'https://jobs.acme.fr/offres/product-manager-42');
});

// ---- CV links: data/dashboard.json -> cv_assets["<num>"] -> cv_url /_blob/<asset_id>, cv_stale from export's hashes ----
const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SHA = 'aa'.repeat(32);
const dash = (assets) => JSON.stringify({ slug: 'fictional-slug', cv_assets: assets });
const appOf = (input, num) => buildSnapshot(input).apps.find((a) => a.num === num);

test('cv_url: a valid asset_id for the app num gives /_blob/<id>; other apps get null', () => {
  const input = loadFixtureInput(NOW);
  input.dashboardJson = dash({ 3: { asset_id: ID, file: 'output/cv-cobalt.pdf', sha256: SHA } });
  const s = buildSnapshot(input);
  assert.equal(s.apps.find((a) => a.num === 3).cv_url, `/_blob/${ID}`);
  assert.ok(s.apps.filter((a) => a.num !== 3).every((a) => a.cv_url === null && a.cv_stale === null));
});

test('cv_url: an asset_id outside [A-Za-z0-9_-]{8,128} is never linked', () => {
  for (const bad of ['short', '../../etc', 'javascript:alert(1)', 'https://evil.example/x.pdf', 'a'.repeat(129), 'abcdefgh/..', 'abc def ghi', 12345678, null, '']) {
    const input = loadFixtureInput(NOW);
    input.dashboardJson = dash({ 3: { asset_id: bad, file: 'output/cv.pdf', sha256: SHA } });
    input.cvFileHashes = { 'output/cv.pdf': 'bb'.repeat(32) };
    const a = appOf(input, 3);
    assert.equal(a.cv_url, null, String(bad));
    assert.equal(a.cv_stale, null, String(bad));
  }
  const ok = loadFixtureInput(NOW);
  ok.dashboardJson = dash({ 3: { asset_id: 'Ab_-0123', file: 'x', sha256: SHA } });
  assert.equal(appOf(ok, 3).cv_url, '/_blob/Ab_-0123');
});

test('cv_url: absent, malformed or oddly shaped dashboard.json leaves every cv_url null, no throw', () => {
  for (const json of [undefined, '', '{not json', 'null', '[]', '"x"', '{"slug":"s"}', '{"cv_assets":[]}', '{"cv_assets":{"3":"x"}}', '{"cv_assets":{"3":null}}']) {
    const input = loadFixtureInput(NOW);
    if (json !== undefined) input.dashboardJson = json;
    const s = buildSnapshot(input);
    assert.equal(s.apps.length, 8, String(json));
    assert.ok(s.apps.every((a) => a.cv_url === null && a.cv_stale === null), String(json));
  }
});

test('cv_stale: true when the file hash differs, false when it matches, null when the file was not hashed', () => {
  const input = loadFixtureInput(NOW);
  input.dashboardJson = dash({
    1: { asset_id: ID, file: 'output/a.pdf', sha256: SHA },
    3: { asset_id: ID, file: 'output/c.pdf', sha256: SHA.toUpperCase() },
    4: { asset_id: ID, file: 'output/d.pdf', sha256: SHA },
  });
  input.cvFileHashes = { 'output/a.pdf': 'bb'.repeat(32), 'output/c.pdf': SHA };
  const s = buildSnapshot(input);
  const by = (n) => s.apps.find((a) => a.num === n);
  assert.equal(by(1).cv_stale, true);
  assert.equal(by(3).cv_stale, false);
  assert.equal(by(4).cv_stale, null);
  assert.equal(by(4).cv_url, `/_blob/${ID}`);
});

test('parseCvAssets: keeps only well-formed entries keyed by tracker num', () => {
  assert.deepEqual(parseCvAssets('{bad'), {});
  assert.deepEqual(parseCvAssets(undefined), {});
  const got = parseCvAssets(dash({ 3: { asset_id: ID, file: 'output/c.pdf', sha256: SHA }, x: { asset_id: ID }, 4: 'nope' }));
  assert.deepEqual(Object.keys(got), ['3']);
  assert.equal(got['3'].file, 'output/c.pdf');
});

// ---- CV pages: cv_assets["<num>"].pages = [<asset id>, …] -> cv_pages ['/_blob/<id>', …] (PNG renders of the PDF) ----
const P1 = 'p1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const P2 = 'p2bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('cv_pages: valid page ids become /_blob/<id> in order; other apps get []', () => {
  const input = loadFixtureInput(NOW);
  input.dashboardJson = dash({ 3: { asset_id: ID, file: 'output/c.pdf', sha256: SHA, pages: [P1, P2] } });
  const s = buildSnapshot(input);
  assert.deepEqual(s.apps.find((a) => a.num === 3).cv_pages, [`/_blob/${P1}`, `/_blob/${P2}`]);
  assert.ok(s.apps.filter((a) => a.num !== 3).every((a) => Array.isArray(a.cv_pages) && a.cv_pages.length === 0));
});

test('cv_pages: an invalid page id is dropped, the valid ones kept; at most 6 pages', () => {
  const input = loadFixtureInput(NOW);
  input.dashboardJson = dash({
    3: { asset_id: ID, pages: [P1, 'javascript:alert(1)', '../../etc/passwd', 'short', 'https://evil.example/x.png', 42, null, { id: P2 }, 'a'.repeat(129), P2] },
    4: { asset_id: ID, pages: Array.from({ length: 9 }, (_, i) => `page${i}xxxxxxxxxxxxxxxx`) },
  });
  const s = buildSnapshot(input);
  assert.deepEqual(s.apps.find((a) => a.num === 3).cv_pages, [`/_blob/${P1}`, `/_blob/${P2}`]);
  assert.deepEqual(s.apps.find((a) => a.num === 4).cv_pages, Array.from({ length: 6 }, (_, i) => `/_blob/page${i}xxxxxxxxxxxxxxxx`));
});

test('cv_pages: missing or not an array -> []; cv_url and cv_stale unchanged', () => {
  for (const pages of [undefined, null, 'x', P1, {}, { 0: P1 }, []]) {
    const input = loadFixtureInput(NOW);
    input.dashboardJson = dash({ 3: { asset_id: ID, file: 'output/c.pdf', sha256: SHA, ...(pages === undefined ? {} : { pages }) } });
    input.cvFileHashes = { 'output/c.pdf': 'bb'.repeat(32) };
    const a = appOf(input, 3);
    assert.deepEqual(a.cv_pages, [], String(pages));
    assert.equal(a.cv_url, `/_blob/${ID}`);
    assert.equal(a.cv_stale, true);
  }
  for (const json of [undefined, '{not json', '{"cv_assets":{"3":null}}']) {
    const input = loadFixtureInput(NOW);
    if (json !== undefined) input.dashboardJson = json;
    assert.ok(buildSnapshot(input).apps.every((a) => Array.isArray(a.cv_pages) && a.cv_pages.length === 0), String(json));
  }
});

test('cv_pages: pages without a valid PDF asset id still show; stale is computed from the PDF hash', () => {
  const input = loadFixtureInput(NOW);
  input.dashboardJson = dash({ 3: { file: 'output/c.pdf', sha256: SHA, pages: [P1] }, 4: { asset_id: 'bad', file: 'output/c.pdf', sha256: SHA, pages: [P2] } });
  input.cvFileHashes = { 'output/c.pdf': 'bb'.repeat(32) };
  const s = buildSnapshot(input);
  const by = (n) => s.apps.find((a) => a.num === n);
  assert.deepEqual([by(3).cv_url, by(3).cv_pages, by(3).cv_stale], [null, [`/_blob/${P1}`], true]);
  assert.deepEqual([by(4).cv_url, by(4).cv_pages, by(4).cv_stale], [null, [`/_blob/${P2}`], true]);
});

// ---- Dossiers: data/dossiers.json + strategy sheets + letter assets -> apps[i].dossier ----
const DOSSIER = (over = {}) => ({
  state: 'pret',
  prepared_at: '2026-11-26T07:55:00Z',
  report_num: 3,
  cv: { pdf: 'output/003-cobalt-cv.pdf', html: 'output/003-cobalt-cv.html' },
  letter: { state: 'a_completer', why: null, why_at: null, pdf: null },
  message: 'Bonjour, je vous propose ma candidature.',
  answers: [{ q: 'Disponibilité ?', a: 'Sous un mois.' }],
  strategy: 'output/003-cobalt-strategie.json',
  check: { ok: true, reasons: [] },
  retouches: [],
  ...over,
});
const SHEET = (over = {}) => ({
  titre_cv: 'Engineering Manager',
  angle: 'Mener des équipes plateforme.',
  lettre_angle: null,
  preuves: [{ texte: 'Équipe de six personnes', source: 'cv.md › expérience' }],
  mots_cles_repris: ['plateforme'],
  mots_cles_ecartes: [{ mot: 'Kubernetes', raison: 'absent de cv.md' }],
  ecarts: [{ exigence: 'Anglais courant', traitement: 'non revendiqué' }],
  verification: { ok: true, reasons: [] },
  ...over,
});
const withDossiers = (dossiers, extra = {}) => ({ ...loadFixtureInput(NOW), dossiers: { schema: 1, dossiers }, ...extra });

test('dossier: a valid dossier gives its fields and its bounded strategy sheet', () => {
  const s = buildSnapshot(withDossiers({ 3: DOSSIER() }, { strategies: { 3: SHEET() } }));
  const d = s.apps.find((a) => a.num === 3).dossier;
  assert.equal(d.strategy.titre_cv, 'Engineering Manager');
  assert.deepEqual(d.strategy.preuves, [{ texte: 'Équipe de six personnes', source: 'cv.md › expérience' }]);
  assert.deepEqual(
    [d.state, d.prepared_at, d.letter_state, d.has_why, d.message, d.answers, d.check_ok, d.check_reasons, d.retouche_pending],
    ['pret', '2026-11-26T07:55:00Z', 'a_completer', false, 'Bonjour, je vous propose ma candidature.', [{ q: 'Disponibilité ?', a: 'Sous un mois.', a_short: null, origin: null }], true, [], false],
  );
  assert.deepEqual([d.letter_url, d.letter_pages, d.letter_stale], [null, [], null]);
  assert.ok(s.apps.filter((a) => a.num !== 3).every((a) => a.dossier === null));
});

test('dossier: a sheet field of 5000 characters is bounded (600 by validateSheet, then 300 for display, R9)', () => {
  const s = buildSnapshot(withDossiers({ 3: DOSSIER() }, { strategies: { 3: SHEET({ angle: 'x'.repeat(5000) }) } }));
  const angle = s.apps.find((a) => a.num === 3).dossier.strategy.angle;
  assert.equal([...angle].length, 300);
  assert.ok(angle.endsWith('…'));
});

test('dossier (R9): sheet strings at most 300 characters and lists at most 8 items, at every depth', () => {
  const long = 'é'.repeat(700);
  const twelve = (f) => Array.from({ length: 12 }, (_, i) => f(i));
  const sheet = SHEET({
    titre_cv: long, angle: long, lettre_angle: long,
    preuves: twelve((i) => ({ texte: `${i}${long}`, source: `cv.md ${long}` })),
    mots_cles_repris: twelve((i) => `${i}${long}`),
    mots_cles_ecartes: twelve((i) => ({ mot: `${i}${long}`, raison: long })),
    ecarts: twelve((i) => ({ exigence: `${i}${long}`, traitement: long })),
    verification: { ok: false, reasons: twelve((i) => `${i}${long}`) },
  });
  const st = buildSnapshot(withDossiers({ 3: DOSSIER() }, { strategies: { 3: sheet } })).apps.find((a) => a.num === 3).dossier.strategy;
  const strings = [];
  const lists = [];
  const walk = (v) => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) { lists.push(v); v.forEach(walk); } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(st);
  assert.ok(strings.length > 0 && strings.every((x) => [...x].length <= 300));
  assert.deepEqual(lists.map((l) => l.length), [8, 8, 8, 8, 8]);
  assert.equal(st.verification.ok, false);
  assert.equal(st.preuves[7].texte.slice(0, 1), '7');
});

test('dossier (R9): answers at most 12 (q 300, a 1000 characters); check_reasons at most 5 of 200 characters', () => {
  const answers = Array.from({ length: 15 }, (_, i) => ({ q: `${i}${'q'.repeat(400)}`, a: 'a'.repeat(1500) }));
  const reasons = Array.from({ length: 7 }, (_, i) => `${i}${'r'.repeat(300)}`);
  const d = buildSnapshot(withDossiers({ 3: DOSSIER({ answers, check: { ok: false, reasons } }) })).apps.find((a) => a.num === 3).dossier;
  assert.equal(d.answers.length, 12);
  assert.ok(d.answers.every((x) => [...x.q].length === 300 && [...x.a].length === 1000));
  assert.deepEqual(d.check_reasons.map((r) => [...r].length), [200, 200, 200, 200, 200]);
  assert.equal(d.check_reasons[4][0], '4');
});

test('dossier: no sheet, or a sheet that is not an object, gives strategy null', () => {
  for (const strategies of [undefined, {}, { 3: null }, { 3: 'x' }, { 3: [] }]) {
    const d = buildSnapshot(withDossiers({ 3: DOSSIER() }, { strategies })).apps.find((a) => a.num === 3).dossier;
    assert.equal(d.strategy, null, JSON.stringify(strategies));
    assert.equal(d.state, 'pret');
  }
});

test('dossier: a num absent from the tracker is ignored; an invalid dossier gives null', () => {
  const s = buildSnapshot(withDossiers({ 42: DOSSIER(), 4: DOSSIER({ state: 'bogus' }), 5: 'x' }, { strategies: { 42: SHEET() } }));
  assert.equal(s.apps.length, 8);
  assert.equal(s.apps.find((a) => a.num === 42), undefined);
  assert.ok(s.apps.every((a) => a.dossier === null));
  for (const dossiers of [undefined, null, 'x', { schema: 1 }, { schema: 1, dossiers: [] }]) {
    const input = { ...loadFixtureInput(NOW), dossiers };
    assert.ok(buildSnapshot(input).apps.every((a) => a.dossier === null), JSON.stringify(dossiers));
  }
});

test('dossier: has_why, letter_state, retouche_pending, check reasons; answers capped at 12', () => {
  const answers = Array.from({ length: 25 }, (_, i) => ({ q: `Question ${i} ?`, a: `Réponse ${i}.` }));
  const s = buildSnapshot(withDossiers({
    3: DOSSIER({ letter: { state: 'prete', why: 'Leur produit plateforme.', why_at: '2026-11-26T20:00:00Z', pdf: 'output/003-lettre.pdf' }, answers }),
    4: DOSSIER({ state: 'a_refaire', letter: { state: 'a_completer', why: '   ', why_at: null, pdf: null },
      check: { ok: false, reasons: ['mot-clé absent du CV : « roadmap »'] },
      retouches: [{ text: 'Plus court.', at: '2026-11-25T10:00:00Z', done_at: '2026-11-26T07:00:00Z' }, { text: 'Titre.', at: '2026-11-26T10:00:00Z', done_at: null }] }),
    5: DOSSIER({ retouches: [{ text: 'Plus court.', at: '2026-11-25T10:00:00Z', done_at: '2026-11-26T07:00:00Z' }] }),
  }));
  const by = (n) => s.apps.find((a) => a.num === n).dossier;
  assert.deepEqual([by(3).letter_state, by(3).has_why, by(3).answers.length, by(3).answers[11].q], ['prete', true, 12, 'Question 11 ?']);
  assert.deepEqual([by(4).state, by(4).has_why, by(4).retouche_pending, by(4).check_ok, by(4).check_reasons],
    ['a_refaire', false, true, false, ['mot-clé absent du CV : « roadmap »']]);
  assert.equal(by(5).retouche_pending, false);
});

test('dossier: why_draft carries the « Pourquoi » answer Claude drafted, never the candidate\'s own', () => {
  const L = (over) => ({ state: 'prete', why: 'Leur produit plateforme.', why_at: '2026-11-26T20:00:00Z', pdf: 'output/003-lettre.pdf', ...over });
  const s = buildSnapshot(withDossiers({
    1: DOSSIER({ report_num: 1, letter: L({ why_by: 'claude' }) }),
    3: DOSSIER({ letter: L({ why_by: 'candidat' }) }),
    4: DOSSIER({ letter: L({}) }),
    5: DOSSIER({ letter: L({ why_by: 'claude', why: 'x'.repeat(900) }) }),
  }));
  const by = (n) => s.apps.find((a) => a.num === n).dossier;
  assert.equal(by(1).why_draft, 'Leur produit plateforme.');
  assert.equal(by(3).why_draft, null);
  assert.equal(by(4).why_draft, null, 'no why_by: the candidate answered (older dossiers)');
  assert.ok([...by(5).why_draft].length <= 500);
});

test('dossier: validated_at is the ISO date of « Valider pour envoi », else null', () => {
  const s = buildSnapshot(withDossiers({
    1: DOSSIER({ report_num: 1, validated_at: '2026-11-28T08:30:00Z' }),
    3: DOSSIER({ validated_at: null }),
    4: DOSSIER(),
    5: DOSSIER({ validated_at: 'hier' }), // invalid: the whole dossier is dropped
  }));
  const by = (n) => s.apps.find((a) => a.num === n).dossier;
  assert.equal(by(1).validated_at, '2026-11-28T08:30:00Z');
  assert.equal(by(3).validated_at, null);
  assert.equal(by(4).validated_at, null);
  assert.equal(by(5), null);
});

// letter_url / letter_pages / letter_stale follow the cv_url / cv_pages / cv_stale rules, from the letter_* fields.
test('dossier: letter_url, letter_pages and letter_stale follow the CV rules; CV fields untouched', () => {
  const input = withDossiers({ 1: DOSSIER({ report_num: 1 }), 3: DOSSIER(), 4: DOSSIER(), 5: DOSSIER() });
  input.dashboardJson = dash({
    3: { asset_id: ID, file: 'output/c.pdf', sha256: SHA, pages: [P1],
      letter_asset_id: ID, letter_file: 'output/l3.pdf', letter_sha256: SHA, letter_pages: [P2, 'javascript:alert(1)'] },
    4: { letter_asset_id: 'javascript:alert(1)', letter_file: 'output/l4.pdf', letter_sha256: SHA, letter_pages: [P1] },
    5: { letter_asset_id: ID, letter_file: 'output/l5.pdf', letter_sha256: SHA.toUpperCase() },
  });
  input.cvFileHashes = { 'output/c.pdf': SHA, 'output/l3.pdf': 'bb'.repeat(32), 'output/l4.pdf': SHA, 'output/l5.pdf': SHA };
  const s = buildSnapshot(input);
  const by = (n) => s.apps.find((a) => a.num === n);
  assert.deepEqual([by(3).dossier.letter_url, by(3).dossier.letter_pages, by(3).dossier.letter_stale], [`/_blob/${ID}`, [`/_blob/${P2}`], true]);
  assert.deepEqual([by(3).cv_url, by(3).cv_pages, by(3).cv_stale], [`/_blob/${ID}`, [`/_blob/${P1}`], false]);
  assert.deepEqual([by(4).dossier.letter_url, by(4).dossier.letter_pages, by(4).dossier.letter_stale], [null, [`/_blob/${P1}`], false]);
  assert.deepEqual([by(4).cv_url, by(4).cv_pages, by(4).cv_stale], [null, [], null]);
  assert.deepEqual([by(5).dossier.letter_url, by(5).dossier.letter_stale], [`/_blob/${ID}`, false]);
  assert.deepEqual([by(1).dossier.letter_url, by(1).dossier.letter_pages, by(1).dossier.letter_stale], [null, [], null]);
});

// ---- Proposals (data/proposals.json) and follow-up texts (data/relances.json) ----
const PROPOSAL = (over = {}) => ({
  id: 'p-0123456789abcdef', ref: 3, to_status: 'Interview',
  evidence: { from: 'rh@cobalt.example', date: '2026-11-26T09:12:00Z', subject: 'Entretien', excerpt: 'Seriez-vous disponible ?' },
  ...over,
});

test('proposals: kept when ref is in the tracker and differs from its current status', () => {
  const input = { ...loadFixtureInput(NOW), proposals: [
    PROPOSAL(),
    PROPOSAL({ id: 'p-1111111111111111', ref: 2, to_status: 'Applied' }), // already Applied
    PROPOSAL({ id: 'p-2222222222222222', ref: 42 }), // not in the tracker
    PROPOSAL({ id: 'p-3333333333333333', ref: 7, to_status: 'Interview' }),
  ] };
  const s = buildSnapshot(input);
  assert.deepEqual(s.proposals, [
    { id: 'p-0123456789abcdef', ref: 3, company: 'Cobalt SAS', from_status: 'Applied', to_status: 'Interview', evidence: PROPOSAL().evidence },
    { id: 'p-3333333333333333', ref: 7, company: 'Gamma Corp', from_status: 'Rejected', to_status: 'Interview', evidence: PROPOSAL().evidence },
  ]);
  for (const proposals of [undefined, null, 'x', {}]) assert.deepEqual(buildSnapshot({ ...loadFixtureInput(NOW), proposals }).proposals, []);
});

test('followups_due: text present when relances gives one for that num, absent otherwise', () => {
  const plain = buildSnapshot(loadFixtureInput(NOW));
  assert.ok(plain.followups_due.length >= 1);
  assert.ok(plain.followups_due.every((f) => !('text' in f)));
  const s = buildSnapshot({ ...loadFixtureInput(NOW), relances: { 2: { text: 'Bonjour,\n\nJe me permets de revenir vers vous.' }, 7: { text: 'Pas due.' } } });
  assert.equal(s.followups_due.find((f) => f.num === 2).text, 'Bonjour,\n\nJe me permets de revenir vers vous.');
  assert.ok(s.followups_due.filter((f) => f.num !== 2).every((f) => !('text' in f)));
  assert.deepEqual(s.followups_due.map((f) => f.num), plain.followups_due.map((f) => f.num)); // a text never makes a follow-up due
});

// ---- A re-evaluated republication: the row keeps its old URL key, the first linked report names the new posting ----
test('url and closes_at come from the first linked report, then the tracker URL cell', async () => {
  const { SCAN_HISTORY_COLUMNS } = await import('../../../lib/scan-history-columns.mjs');
  const A = 'https://jobs.acme.fr/offres/ancienne-annonce-7';
  const B = 'https://jobs.acme.fr/offres/nouvelle-annonce-8';
  const report = (num, url) => ({ num, content: `# Evaluation: Acme — Chef de projet\n\n**Date:** 2026-11-28\n**URL:** ${url}\n**Score:** 4.1/5\n**Legitimacy:** High Confidence\n` });
  const shRow = (url, day) => SCAN_HISTORY_COLUMNS.map((c) => ({ url, first_seen: '2026-11-28', status: 'added', closes_at: day })[c] ?? '').join('\t');
  const input = {
    trackerContent: [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      `| 5 | 2026-11-28 | Acme | Chef de projet | 4.1/5 | Evaluated | ❌ | [31](reports/031-acme.md) / [12](reports/012-acme.md) | Re-eval | ${A} |`,
      `| 6 | 2026-11-28 | Acme | Autre poste | 3.0/5 | Evaluated | ❌ | — | no report | ${A} |`,
      '',
    ].join('\n'),
    statusLogContent: '', followupsContent: '', pipelineContent: '', profileYaml: '', now: NOW,
    reports: [report(31, B), report(12, A)],
    scanHistoryContent: `${SCAN_HISTORY_COLUMNS.join('\t')}\n${shRow(A, '2026-12-01')}\n${shRow(B, '2026-12-15')}\n`,
  };
  const s = buildSnapshot(input);
  const five = s.apps.find((a) => a.num === 5);
  assert.equal(five.report_num, 31);
  assert.equal(five.url, B);
  assert.equal(five.closes_at, '2026-12-15');
  const six = s.apps.find((a) => a.num === 6);
  assert.equal(six.url, A, 'no report: the tracker URL cell is the fallback');
  assert.equal(six.closes_at, '2026-12-01');
});

// ---- Task 3: kit, posting age, ATS, via, salary, dossier fields, prep requests ----
const kitOf = (s) => Object.fromEntries(s.kit.map((e) => [e.key + (e.key === 'language' ? `:${e.label}` : ''), e.value]));
const withProfile = (yaml, mut = {}) => ({ ...loadFixtureInput(NOW), profileYaml: yaml, ...mut });
const fixtureDossiers = async () => JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/root/data/dossiers.json', import.meta.url), 'utf8'));

test('kit: entries in order from the fixture profile', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.deepEqual(s.kit.map((e) => e.key), [
    'first_name', 'last_name', 'email', 'phone', 'phone_intl', 'city', 'linkedin', 'driving_licence',
    'language', 'language', 'years_experience', 'notice', 'consent_data', 'consent_offers', 'salary_digits', 'salary_sentence',
  ]);
  assert.ok(s.kit.every((e) => typeof e.label === 'string' && e.label && typeof e.value === 'string' && e.value));
  const k = kitOf(s);
  assert.equal(k.first_name, 'Camille');
  assert.equal(k.last_name, 'Test');
  assert.equal(k.phone, '06 12 34 56 78');
  assert.equal(k.phone_intl, '+33 6 12 34 56 78');
  assert.equal(k.city, 'Lyon');
  assert.equal(k.linkedin, 'https://www.linkedin.com/in/camille-test');
  assert.equal(k.driving_licence, 'Permis B');
  assert.equal(k['language:Allemand'], 'Courant (C1)');
  assert.equal(k.years_experience, '8');
  assert.equal(k.notice, '30 jours');
  assert.equal(k.consent_data, 'Oui');
  assert.equal(k.consent_offers, 'Non');
  assert.equal(k.salary_digits, '42000');
});

test('kit carries civilite and agent_public', () => {
  const yaml = 'candidate:\n  full_name: "Camille Test"\n  email: "camille@example.com"\nform_kit:\n  civilite: "Madame"\n  agent_public: "Non"\n';
  const k = buildSnapshot(withProfile(yaml)).kit;
  assert.deepEqual(k.map((e) => e.key), ['first_name', 'last_name', 'civilite', 'email', 'agent_public']);
  assert.deepEqual(k.find((e) => e.key === 'civilite'), { key: 'civilite', label: 'Civilité', value: 'Madame' });
  assert.deepEqual(k.find((e) => e.key === 'agent_public'), { key: 'agent_public', label: 'Agent public', value: 'Non' });
  // data/form-kit.json wins over the profile for agent_public; civilite is read from the profile only
  const over = buildSnapshot({ ...withProfile(yaml), formKitJson: JSON.stringify({ schema: 1, values: { agent_public: 'Oui', civilite: 'Monsieur' } }) }).kit;
  assert.equal(over.find((e) => e.key === 'agent_public').value, 'Oui');
  assert.equal(over.find((e) => e.key === 'civilite').value, 'Madame');
  // buildKit is exported and gives the same list
  assert.deepEqual(buildKit(yaml, null), k);
  assert.deepEqual(buildKit('', null), []);
});

test('kit: a non-French phone has no phone_intl; no form_kit keeps the candidate entries only', () => {
  const s = buildSnapshot(withProfile('candidate:\n  full_name: "Camille Test"\n  email: "camille@example.com"\n  phone: "+1-555-0123"\n'));
  assert.deepEqual(s.kit.map((e) => e.key), ['first_name', 'last_name', 'email', 'phone']);
  const t = buildSnapshot(withProfile('candidate:\n  full_name: "Camille"\n  phone: "0612345678"\n'));
  assert.deepEqual(t.kit.map((e) => [e.key, e.value]), [['first_name', 'Camille'], ['phone', '0612345678'], ['phone_intl', '+33 6 12 34 56 78']]);
});

test('kit: notice from cover_letter, form_kit.notice wins; unreadable profile gives []', () => {
  const only = buildSnapshot(withProfile('candidate:\n  full_name: "Camille Test"\ncover_letter:\n  notice_period_days: 30\n'));
  assert.equal(kitOf(only).notice, '30 jours');
  const own = buildSnapshot(withProfile('candidate:\n  full_name: "Camille Test"\ncover_letter:\n  notice_period_days: 30\nform_kit:\n  notice: "1 mois"\n'));
  assert.equal(kitOf(own).notice, '1 mois');
  for (const bad of ['', 'a: [unclosed', '- just\n- a list\n', null]) assert.deepEqual(buildSnapshot(withProfile(bad)).kit, []);
});

test('kit: values are one line, at most 300 characters', () => {
  const long = 'x'.repeat(400);
  const s = buildSnapshot(withProfile(`candidate:\n  full_name: "Camille Test"\nform_kit:\n  salary_sentence: "${long}"\n  driving_licence: "a\\nb"\n`));
  const k = kitOf(s);
  assert.equal([...k.salary_sentence].length, 300);
  assert.ok(k.salary_sentence.endsWith('…'));
  assert.equal(k.driving_licence, 'a b');
});

test('apps[i].posted and ats', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.deepEqual(s.apps.find((a) => a.num === 1).posted, { on: '2026-11-18', basis: 'publiee', days: 9 });
  assert.deepEqual(s.apps.find((a) => a.num === 2).posted, { on: '2026-11-09', basis: 'vue', days: 18 });
  assert.equal(s.apps.find((a) => a.num === 1).ats, null);
  const input = loadFixtureInput(NOW);
  input.reports = input.reports.map((r) => ({ ...r, content: r.content.replace(/^\*\*URL:\*\*.*$/m, '**URL:** https://jobs.smartrecruiters.com/Acme/1-pm') }));
  assert.equal(buildSnapshot(input).apps.find((a) => a.num === 1).ats, 'smartrecruiters');
});

test('apps[i].posted: an absurd tracker date gives null', () => {
  const input = loadFixtureInput(NOW);
  input.trackerContent = input.trackerContent.replace('| 2026-11-09 |', '| 2027-01-01 |');
  assert.equal(buildSnapshot(input).apps.find((a) => a.num === 2).posted, null);
});

test('apps[i].via and salary', () => {
  const input = loadFixtureInput(NOW);
  input.trackerContent = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | Via |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
    '| 1 | 2026-11-20 | Acme | PM | 4.2/5 | Evaluated | ✅ | [1](reports/001-acme-pm.md) | n | Agence Test |',
    '| 2 | 2026-11-09 | Borealis | Data | 3.9/5 | Applied | ❌ | — | n | — |',
    '| 3 | 2026-11-21 | Cobalt | EM | 4.0/5 | Applied | ✅ | — | n |  |',
  ].join('\n');
  input.reports = input.reports.map((r) => ({ ...r, content: r.content.replace('**Score:**', '**Rémunération:** 30-35 k€ + variable\n**Score:**') }));
  const s = buildSnapshot(input);
  assert.equal(s.apps[0].via, 'Agence Test');
  assert.equal(s.apps[1].via, null);
  assert.equal(s.apps[2].via, null);
  assert.equal(s.apps[0].salary, '30-35 k€ + variable');
  assert.equal(s.apps[1].salary, null);
  assert.equal(buildSnapshot(loadFixtureInput(NOW)).apps[0].via, null);
});

test('dossier carries a_short, origin, letter_text, source_choice and the bounded contact', async () => {
  const d = buildSnapshot(loadFixtureInput(NOW)); // no dossiers in the helper input
  assert.equal(d.apps[0].dossier, null);
  const input = loadFixtureInput(NOW);
  input.dossiers = await fixtureDossiers();
  const a = buildSnapshot(input).apps.find((x) => x.num === 1).dossier;
  assert.equal(a.answers[0].a_short, 'Sous un mois.');
  assert.equal(a.answers[0].origin, null);
  assert.equal(a.answers[1].a_short, null);
  assert.equal(a.answers[1].origin, 'annonce');
  assert.equal(a.letter_text, 'Madame, Monsieur,\n\nJe vous propose ma candidature.\n\nBien cordialement,\nCamille Test');
  assert.equal(a.source_choice, "Site de l'entreprise");
  assert.equal(a.contact.name, 'Alex Exemple');
  assert.equal(a.contact.profile_url, 'https://www.linkedin.com/in/alex-exemple');
  const f = buildSnapshot(input).apps.find((x) => x.num === 6).dossier;
  assert.equal(f.letter_text, null);
  assert.equal(f.source_choice, null);
  assert.equal(f.contact, null);
});

test('dossier text fields are bounded with a final ellipsis', async () => {
  const input = loadFixtureInput(NOW);
  input.dossiers = await fixtureDossiers();
  const d = input.dossiers.dossiers['1'];
  d.answers[0].a_short = 'a'.repeat(700);
  d.letter.text = 'l'.repeat(7000);
  d.source_choice = 's'.repeat(300);
  d.contact.note = 'n'.repeat(700);
  d.contact.message = 'm'.repeat(2000);
  d.contact.name = 'N'.repeat(200);
  d.contact.title = 'T'.repeat(200);
  const o = buildSnapshot(input).apps.find((x) => x.num === 1).dossier;
  const check = (v, max, ch) => { assert.equal([...v].length, max); assert.equal(v, ch.repeat(max - 1) + '…'); };
  check(o.answers[0].a_short, 600, 'a');
  check(o.letter_text, 6000, 'l');
  check(o.source_choice, 120, 's');
  check(o.contact.note, 600, 'n');
  check(o.contact.message, 1500, 'm');
  check(o.contact.name, 120, 'N');
  check(o.contact.title, 120, 'T');
});

test('an invalid or hostile contact is dropped, the rest of the dossier stays', async () => {
  for (const patch of [
    { profile_url: 'https://linkedin.com.evil.test/in/x' },
    { profile_url: 'javascript:alert(1)' },
    { name: 'Alex\u0000' },
    { search_url: 'https://evil.test/search' },
  ]) {
    const input = loadFixtureInput(NOW);
    input.dossiers = await fixtureDossiers();
    Object.assign(input.dossiers.dossiers['1'].contact, patch);
    const o = buildSnapshot(input).apps.find((x) => x.num === 1).dossier;
    assert.equal(o.contact, null, JSON.stringify(patch));
    assert.equal(o.state, 'pret');
    assert.equal(o.answers.length, 2);
  }
  const input = loadFixtureInput(NOW);
  input.dossiers = await fixtureDossiers();
  input.dossiers.dossiers['1'].contact.name = '<img src=x onerror=alert(1)>';
  assert.equal(buildSnapshot(input).apps.find((x) => x.num === 1).dossier.contact.name, '<img src=x onerror=alert(1)>', 'plain text name is kept as data, escaped by the page');
});

test('a closed row (Rejected, Discarded, SKIP) never exports a contact', async () => {
  const input = loadFixtureInput(NOW);
  const store = await fixtureDossiers();
  for (const [num, status] of [[7, 'Rejected'], [8, 'SKIP'], [3, 'Discarded']]) {
    store.dossiers[String(num)] = { ...JSON.parse(JSON.stringify(store.dossiers['1'])), report_num: num };
    if (status === 'Discarded') input.trackerContent = input.trackerContent.replace(/^(\| 3 \|.*?)\| Applied \|/m, '$1| Discarded |');
  }
  input.dossiers = store;
  const s = buildSnapshot(input);
  for (const num of [3, 7, 8]) {
    const o = s.apps.find((x) => x.num === num);
    assert.ok(['Discarded', 'Rejected', 'SKIP'].includes(o.status), `${num} ${o.status}`);
    assert.ok(o.dossier, `dossier ${num} present`);
    assert.equal(o.dossier.contact, null, `contact ${num}`);
  }
  assert.ok(s.apps.find((x) => x.num === 1).dossier.contact);
});

test('prep_requested_at comes from input.prepRequests', () => {
  const input = loadFixtureInput(NOW);
  input.prepRequests = { 1: { requested_at: '2026-11-26T08:15:00Z' } };
  const s = buildSnapshot(input);
  assert.equal(s.apps.find((a) => a.num === 1).prep_requested_at, '2026-11-26T08:15:00Z');
  assert.equal(s.apps.find((a) => a.num === 2).prep_requested_at, null);
  for (const bad of [undefined, null, [], 'x']) {
    input.prepRequests = bad;
    assert.ok(buildSnapshot(input).apps.every((a) => a.prep_requested_at === null));
  }
});

// an Evaluated row whose URL is an aggregator listing is unconfirmed at the employer
test('apps[i].unconfirmed: true only for an Evaluated row whose URL is an aggregator listing', () => {
  const AGG = 'https://fr.indeed.com/viewjob?jk=0123456789abcdef';
  const base = buildSnapshot(loadFixtureInput(NOW));
  assert.ok(base.apps.every((a) => a.unconfirmed === false), 'employer URLs and no URL: false');
  const input = loadFixtureInput(NOW);
  input.reports = input.reports.map((r) => ({ ...r, content: r.content.replace('**URL:** https://jobs.acme.fr/offres/product-manager-42', `**URL:** ${AGG}`) }));
  // row 3 (Applied) points at an aggregator too: a row already sent is never flagged
  input.trackerContent = input.trackerContent.replace('| 3 | 2026-11-21 | Cobalt SAS | Engineering Manager | 4.0/5 | Applied | ✅ | — |',
    '| 3 | 2026-11-21 | Cobalt SAS | Engineering Manager | 4.0/5 | Applied | ✅ | [1](reports/001-acme-pm.md) |');
  assert.match(input.trackerContent, /\| 3 \|[^\n]*001-acme-pm/);
  const s = buildSnapshot(input);
  const a1 = s.apps.find((a) => a.num === 1);
  assert.equal(a1.url, AGG);
  assert.equal(a1.unconfirmed, true);
  assert.equal(s.apps.find((a) => a.num === 3).url, AGG);
  assert.equal(s.apps.find((a) => a.num === 3).unconfirmed, false);
  assert.ok(s.apps.filter((a) => a.num !== 1).every((a) => a.unconfirmed === false));
});

// ---- final review: location, bounded urls, via and salary ----
test('apps[i].location: scan-history location by posting key, the tracker cell first, one line bounded to 120', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.equal(s.apps.find((a) => a.num === 1).location, 'Paris');
  assert.equal(s.apps.find((a) => a.num === 2).location, null);
  const input = loadFixtureInput(NOW);
  input.trackerContent = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | Location |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|----------|',
    '| 1 | 2026-11-20 | Acme | PM | 4.2/5 | Evaluated | ✅ | [1](reports/001-acme-pm.md) | n | Lyon,   télétravail partiel |',
    `| 2 | 2026-11-09 | Borealis | Data | 3.9/5 | Applied | ❌ | — | n | ${'V'.repeat(200)} |`,
  ].join('\n');
  const t = buildSnapshot(input);
  assert.equal(t.apps[0].location, 'Lyon, télétravail partiel');
  assert.equal([...t.apps[1].location].length, 120);
  assert.ok(t.apps[1].location.endsWith('…'));
});

test('contact urls over 500 characters become null (never cut); via and salary over 200 are cut with an ellipsis', async () => {
  const { readDossiers } = await import('../../agents/lib/dossiers.mjs');
  const { FIXTURE_ROOT } = await import('./helpers.mjs');
  const input = loadFixtureInput(NOW);
  input.dossiers = readDossiers(FIXTURE_ROOT);
  const c = input.dossiers.dossiers['1'].contact;
  c.source_url = `https://exemple.test/${'a'.repeat(600)}`;
  const o = buildSnapshot(input).apps.find((x) => x.num === 1).dossier.contact;
  assert.equal(o.source_url, null);
  assert.equal(o.search_url, c.search_url);
  c.source_url = `https://exemple.test/${'a'.repeat(400)}`;
  assert.equal(buildSnapshot(input).apps.find((x) => x.num === 1).dossier.contact.source_url, c.source_url);
  input.trackerContent = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | Via |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|-----|',
    `| 1 | 2026-11-20 | Acme | PM | 4.2/5 | Evaluated | ✅ | [1](reports/001-acme-pm.md) | n | ${'A'.repeat(300)} |`,
  ].join('\n');
  input.reports = input.reports.map((r) => ({ ...r, content: r.content.replace('**Score:**', `**Rémunération:** ${'9'.repeat(300)}\n**Score:**`) }));
  const a = buildSnapshot(input).apps[0];
  for (const v of [a.via, a.salary]) {
    assert.equal([...v].length, 200);
    assert.ok(v.endsWith('…'));
  }
});

// ---- Cap (livraison 1, task 5): tri, première apparition, commune, doublons, archivage, écartées du triage, routine ----
test('fixture: apps carry the effective tri (Evaluated only), first_seen_at and commune from data/cap-offres.json', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.equal(s.apps.length, 8);
  const byNum = Object.fromEntries(s.apps.map((a) => [a.num, a]));
  assert.deepEqual(byNum[1].tri, { verdict: 'garde', raison: null, par_candidat: false, at: '2026-11-20T11:05:00.000Z' });
  assert.equal(byNum[1].first_seen_at, '2026-11-20T11:00:00.000Z');
  assert.equal(byNum[1].commune, 'Bourg-Exemple');
  assert.equal(byNum[3].tri, null, 'not Evaluated: no tri');
  assert.equal(byNum[3].commune, 'Ville-Témoin');
  assert.equal(byNum[8].tri, null, 'SKIP: no tri, even with a verdict');
  assert.deepEqual([byNum[2].tri, byNum[2].first_seen_at, byNum[2].commune], [null, null, null]);
  assert.ok(s.apps.every((a) => !('sources' in a) && !('notes' in a)));
});

test('fixture: meta.routine from routine-state.json, heure "07:00" without cap.routine_heure', () => {
  const s = buildSnapshot(loadFixtureInput(NOW));
  assert.deepEqual(s.routine, { at: '2026-11-27T06:12:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }], heure: '07:00' });
});

test('routine: no run status gives {at: null, echecs: []}; heure read from cap.routine_heure when it is HH:MM', () => {
  const input = loadFixtureInput(NOW);
  input.routineState = null;
  assert.deepEqual(buildSnapshot(input).routine, { at: null, echecs: [], heure: '07:00' });
  for (const [value, heure] of [['"06:30"', '06:30'], ['"23:59"', '23:59'], ['"24:00"', '07:00'], ['"7:00"', '07:00'], ['"06:30 "', '07:00'], ['630', '07:00'], ['[1]', '07:00']]) {
    input.profileYaml = `${loadFixtureInput(NOW).profileYaml}\ncap:\n  routine_heure: ${value}\n`;
    assert.equal(buildSnapshot(input).routine.heure, heure, value);
  }
});

test('tri: the candidate choice wins, with no reason; an item with no verdict gives tri null', () => {
  const input = loadFixtureInput(NOW);
  input.capOffres['1'].tri.par_candidat = { verdict: 'ecarte', at: '2026-11-26T09:00:00.000Z' };
  assert.deepEqual(buildSnapshot(input).apps.find((a) => a.num === 1).tri, { verdict: 'ecarte', raison: null, par_candidat: true, at: '2026-11-26T09:00:00.000Z' });
  input.capOffres['1'].tri = { ...input.capOffres['1'].tri, verdict: null, par_candidat: null };
  assert.equal(buildSnapshot(input).apps.find((a) => a.num === 1).tri, null);
  const a = buildSnapshot({ ...loadFixtureInput(NOW), capOffres: undefined }).apps.find((x) => x.num === 1);
  assert.deepEqual([a.tri, a.first_seen_at, a.commune], [null, null, null]);
});

test('doublons: a row linked by doublon_de folds into the card kept, which lists both sources', () => {
  const input = loadFixtureInput(NOW);
  input.capOffres['4'] = { first_seen_at: null, tri: null, doublon_de: 3, verifiee_at: null };
  const s = buildSnapshot(input);
  assert.equal(s.apps.length, 7);
  assert.equal(s.apps.find((a) => a.num === 4), undefined);
  assert.deepEqual(s.apps.find((a) => a.num === 3).sources.map((x) => x.num), [3, 4]);
  assert.equal(s.timeline.reduce((n, d) => n + d.applied, 0), buildSnapshot(loadFixtureInput(NOW)).timeline.reduce((n, d) => n + d.applied, 0), 'the timeline still counts every row');
});

test('doublons: a note « doublon de #N » in the tracker links rows too, and the note itself is not exported', () => {
  const input = loadFixtureInput(NOW);
  input.trackerContent = input.trackerContent.replace('| Delta Labs | Platform Engineer | 3.8/5 | Applied | ❌ | — | Fictional fixture |',
    '| Delta Labs | Platform Engineer | 3.8/5 | Applied | ❌ | — | Fictional fixture, doublon de #3 |');
  const s = buildSnapshot(input);
  assert.deepEqual(s.apps.map((a) => a.num), [1, 2, 3, 5, 6, 7, 8]);
  assert.ok(s.apps.every((a) => !('notes' in a)));
});

test('archive: a Rejected row older than 30 days and an Evaluated row set aside 31 days ago leave; their URLs stay « in the tracker »', () => {
  const input = loadFixtureInput(new Date('2026-12-14T10:00:00Z'));
  input.capOffres['1'].tri.verdict = 'ecarte';
  input.capOffres['1'].tri.at = '2026-11-13T09:00:00.000Z';
  input.discardLogContent += '2026-12-13T06:00:00.000Z\thttps://jobs.acme.fr/offres/product-manager-42\tHors zone\n';
  const s = buildSnapshot(input);
  assert.equal(s.apps.find((a) => a.num === 7), undefined, 'Rejected, last change 2026-11-12');
  assert.equal(s.apps.find((a) => a.num === 1), undefined, 'ecarte on 2026-11-13');
  assert.ok(s.apps.find((a) => a.num === 8), 'SKIP of 2026-11-22 stays');
  assert.ok(!s.ecartees_triage.some((e) => e.url === 'https://jobs.acme.fr/offres/product-manager-42'));
});

test('fixture: ecartees_triage skips damaged, old and Pending lines; company and role from scan-history, else the host', () => {
  assert.deepEqual(buildSnapshot(loadFixtureInput(NOW)).ecartees_triage, [
    { url: 'https://careers.hotel-exemple.test/offres/77', company: 'careers.hotel-exemple.test', role: null, raison: 'Hors zone : Ville-Lointaine, 105 km', at: '2026-11-26T06:31:00.000Z' },
    { url: 'https://jobs.kilo-exemple.test/offre/12', company: 'Kilo Exemple', role: 'Comptable', raison: 'Hors famille : comptabilité', at: '2026-11-25T06:30:00.000Z' },
  ]);
});

test('Cap fields on empty inputs: no tri, no discards, default routine', () => {
  const s = buildSnapshot({ trackerContent: '', statusLogContent: '', followupsContent: '', pipelineContent: '', reports: [], profileYaml: '', now: NOW });
  assert.deepEqual(s.ecartees_triage, []);
  assert.deepEqual(s.routine, { at: null, echecs: [], heure: '07:00' });
});

// ---- Cap fix: offre_fermee; proposals and follow-ups of absorbed or archived rows ----
test('offre_fermee: true only for a Discarded row whose note says « offre fermée » (any case, any accents)', () => {
  const input = loadFixtureInput(NOW);
  input.trackerContent = input.trackerContent
    .replace('| Gamma Corp | Analyst | 3.5/5 | Rejected | ❌ | — | Fictional fixture |', '| Gamma Corp | Analyst | 3.5/5 | Discarded | ❌ | — | Fictional, OFFRE FERMEE le 2026-11-20 |')
    .replace('| Delta Labs | Platform Engineer | 3.8/5 | Applied | ❌ | — | Fictional fixture |', '| Delta Labs | Platform Engineer | 3.8/5 | Discarded | ❌ | — | Pas pour moi |')
    .replace('| Hacker | 2.1/5 | SKIP | ❌ | — | Hostile company name fixture |', '| Hacker | 2.1/5 | SKIP | ❌ | — | offre fermée |');
  const byNum = Object.fromEntries(buildSnapshot(input).apps.map((a) => [a.num, a]));
  assert.equal(byNum[7].offre_fermee, true);
  assert.equal(byNum[4].offre_fermee, false, 'Discarded by the candidate');
  assert.equal(byNum[8].offre_fermee, false, 'SKIP, not Discarded');
  assert.equal(byNum[1].offre_fermee, false);
  input.trackerContent = input.trackerContent.replace('OFFRE FERMEE', 'Offre fermée');
  assert.equal(buildSnapshot(input).apps.find((a) => a.num === 7).offre_fermee, true);
});

const proposal = (id, ref, to) => ({ id: `p-${id}`, ref, to_status: to, evidence: { from: 'rh@exemple.test', date: '2026-11-26T08:00:00Z', subject: 'Fictif', excerpt: 'Fictif.' } });

test('proposals: an absorbed row re-points to the kept card, dropped when the kept card already has that status', () => {
  const input = loadFixtureInput(NOW);
  input.capOffres['4'] = { first_seen_at: null, tri: null, doublon_de: 3, verifiee_at: null };
  input.proposals = [proposal('0000000000000001', 4, 'Interview'), proposal('0000000000000002', 4, 'Applied'), proposal('0000000000000003', 6, 'Offer')];
  const s = buildSnapshot(input);
  assert.deepEqual(s.proposals.map((p) => [p.id, p.ref, p.company, p.from_status, p.to_status]), [
    ['p-0000000000000001', 3, 'Cobalt SAS', 'Applied', 'Interview'],
    ['p-0000000000000003', 6, 'Foxtrot', 'Interview', 'Offer'],
  ]);
});

test('proposals: a proposal whose row is archived is dropped', () => {
  const input = loadFixtureInput(new Date('2026-12-14T10:00:00Z'));
  input.proposals = [proposal('0000000000000004', 7, 'Interview'), proposal('0000000000000005', 8, 'Applied')];
  assert.deepEqual(buildSnapshot(input).proposals.map((p) => p.ref), [8]);
});

test('followups_due: an absorbed row has no follow-up of its own', () => {
  const input = loadFixtureInput(NOW);
  assert.deepEqual(buildSnapshot(input).followups_due.map((f) => f.num), [2, 5, 6]);
  input.capOffres['2'] = { first_seen_at: null, tri: null, doublon_de: 5, verifiee_at: null };
  const s = buildSnapshot(input);
  assert.deepEqual(s.followups_due.map((f) => f.num), [5, 6]);
  assert.deepEqual(s.apps.find((a) => a.num === 5).sources.map((x) => x.num), [5, 2]);
});

test('snapshot meta carries bilan and kit mobility from form-kit.json', () => {
  const input = { ...loadFixtureInput(NOW), formKitJson: '{"schema":1,"values":{"mobility":"Prêt à déménager"}}' };
  const s = buildSnapshot(input);
  assert.equal(typeof s.bilan, 'object');
  assert.ok(s.bilan.semaine);
  assert.deepEqual(s.kit.find((k) => k.key === 'mobility'), { key: 'mobility', label: 'Mobilité', value: 'Prêt à déménager' });
});

test('form-kit.json values replace profile form_kit for notice and salary_sentence', () => {
  const input = { ...loadFixtureInput(NOW), formKitJson: '{"schema":1,"values":{"notice":"2 mois","salary_sentence":"Selon profil"}}' };
  const kit = buildSnapshot(input).kit;
  assert.equal(kit.find((k) => k.key === 'notice').value, '2 mois');
  assert.equal(kit.find((k) => k.key === 'salary_sentence').value, 'Selon profil');
});

test('unreadable form-kit.json is ignored', () => {
  const s = buildSnapshot({ ...loadFixtureInput(NOW), formKitJson: '{' });
  assert.ok(!s.kit.some((k) => k.key === 'mobility'));
  assert.ok(!buildSnapshot({ ...loadFixtureInput(NOW), formKitJson: null }).kit.some((k) => k.key === 'mobility'));
});

test('snapshot.analyses lists the registry of the last 30 days, without the pasted text', () => {
  const item = (o) => ({ url: 'https://jobs.lima-exemple.test/1', text: 'secret text', requested_at: '2026-11-26T09:00:00Z', state: 'en_attente', num: null, raison: null, ...o });
  const capAnalyses = {
    b: item({ requested_at: '2026-11-27T08:00:00Z', state: 'faite', num: 12 }),
    a: item({ requested_at: '2026-11-26T09:00:00Z', state: 'texte_requis', raison: 'page illisible' }),
    old: item({ requested_at: '2026-10-01T09:00:00Z', state: 'faite', num: 3 }),
  };
  const s = buildSnapshot({ ...loadFixtureInput(NOW), capAnalyses });
  assert.deepEqual(s.analyses, [
    { id: 'a', url: 'https://jobs.lima-exemple.test/1', state: 'texte_requis', num: null, raison: 'page illisible', requested_at: '2026-11-26T09:00:00Z' },
    { id: 'b', url: 'https://jobs.lima-exemple.test/1', state: 'faite', num: 12, raison: null, requested_at: '2026-11-27T08:00:00Z' },
  ]);
  assert.deepEqual(buildSnapshot(loadFixtureInput(NOW)).analyses, []);
});

test('snapshot carries the last 7 days of corrections', () => {
  const c = (id, at, extra = {}) => ({ id, at, souci: 'routine_echec', cause: 'Cause fictive', type: 'code', etat: 'en_service', pr: null, sha: null, resume: 'Résumé fictif', rechute: false, ...extra });
  const items = [
    c('c-out-00000001', '2026-11-20T22:30:00Z'), // 20 Nov 23:30 in Paris: the 8th day back
    c('c-in-000000001', '2026-11-20T23:30:00Z'), // 21 Nov 00:30 in Paris: the 7th day
    c('c-b-0000000002', '2026-11-26T09:00:00Z', { pr: 41 }),
    c('c-a-0000000001', '2026-11-27T08:00:00Z', { pr: 42, type: 'donnees' }),
  ];
  const dashboardJson = JSON.stringify({ repo: 'exemple-org/cap.exemple' });
  const s = buildSnapshot({ ...loadFixtureInput(NOW), corrections: items, dashboardJson });
  assert.deepEqual(s.corrections.map((x) => x.id), ['c-a-0000000001', 'c-b-0000000002', 'c-in-000000001']);
  assert.deepEqual(s.corrections.map((x) => x.pr_url), ['https://github.com/exemple-org/cap.exemple/pull/42', 'https://github.com/exemple-org/cap.exemple/pull/41', null]);
  const many = Array.from({ length: 30 }, (_, i) => c(`c-m-${String(i).padStart(8, '0')}`, `2026-11-27T08:${String(i).padStart(2, '0')}:00Z`));
  assert.equal(buildSnapshot({ ...loadFixtureInput(NOW), corrections: many }).corrections.length, 20);
  const noRepo = (dj) => buildSnapshot({ ...loadFixtureInput(NOW), corrections: [c('c-p-00000001', '2026-11-27T08:00:00Z', { pr: 5 })], dashboardJson: dj }).corrections[0].pr_url;
  assert.equal(noRepo('{}'), null);
  assert.equal(noRepo(JSON.stringify({ repo: 'a/b c' })), null);
  assert.equal(noRepo(JSON.stringify({ repo: 'a/b/../c' })), null);
  assert.equal(noRepo('{nope'), null);
  assert.equal(buildSnapshot({ ...loadFixtureInput(NOW), corrections: [c('c-q-00000001', '2026-11-27T08:00:00Z')], dashboardJson }).corrections[0].pr_url, null);
  assert.deepEqual(buildSnapshot(loadFixtureInput(NOW)).corrections, []);
});
