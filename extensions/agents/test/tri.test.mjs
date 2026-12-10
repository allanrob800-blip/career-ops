import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { readTriRules, decide, parisNoonIso } from '../lib/tri.mjs';
import { runTri } from '../tri.mjs';
import { haversineKm } from '../lib/geo.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PROFILE = `cap_tri:
  familles:
    - { nom: "Famille A", intitules: ["Intitulé 1"] }
  reference: { ville: "Villeville", lat: 47.5, lon: -0.5 }
  rayon_km: 30
  terrain: { region: "Région X", accepte: true }
`;
const rules = readTriRules(PROFILE);
const T = (o = {}) => ({ famille: 'Famille A', metier: 'Métier test', commune: 'Bourg-Exemple', terrain_region: 'non', ...o });
const NEAR = { lat: 47.55, lon: -0.5 };
const FAR = { lat: 48.445, lon: -0.5 }; // ~105 km

test('readTriRules', () => {
  assert.equal(readTriRules('cap:\n  routine_heure: "07:00"\n'), null);
  assert.equal(readTriRules(PROFILE.replace('rayon_km: 30', 'rayon_km: -3')), null);
  assert.equal(readTriRules(PROFILE.replace('lat: 47.5', 'lat: "x"')), null);
  assert.equal(readTriRules(PROFILE.replace(/  familles:\n.*\n/, '  familles: []\n')).familles.length, 0);
  assert.equal(rules.rayon_km, 30);
  assert.equal(rules.terrain.region, 'Région X');
});

test('decide: one test per row of the table, in order', () => {
  assert.deepEqual(decide(T({ famille: 'autre' }), NEAR, rules), { verdict: 'ecarte', raison: 'Autre métier : Métier test' });
  assert.deepEqual(decide(T({ famille: 'autre', metier: null }), NEAR, rules), { verdict: 'ecarte', raison: 'Autre métier : non précisé' });
  assert.deepEqual(decide(T({ famille: null }), NEAR, rules), { verdict: 'a_verifier', raison: 'Métier à confirmer : Métier test' });
  assert.deepEqual(decide(T({ famille: 'Inconnue', metier: null }), NEAR, rules), { verdict: 'a_verifier', raison: 'Métier à confirmer : non précisé' });
  assert.deepEqual(decide(T({ commune: null, terrain_region: 'oui' }), null, rules), { verdict: 'garde', raison: null });
  assert.deepEqual(decide(T({ commune: null }), null, rules), { verdict: 'a_verifier', raison: 'Lieu inconnu : où se trouve le poste ?' });
  assert.deepEqual(decide(T(), null, rules), { verdict: 'a_verifier', raison: 'Lieu à situer : Bourg-Exemple' });
  assert.deepEqual(decide(T(), NEAR, rules), { verdict: 'garde', raison: null });
  assert.deepEqual(decide(T({ terrain_region: 'oui' }), FAR, rules), { verdict: 'garde', raison: null });
  assert.deepEqual(decide(T({ terrain_region: 'inconnu' }), FAR, rules), { verdict: 'a_verifier', raison: 'Poste de terrain : le secteur couvre-t-il Région X ?' });
  assert.deepEqual(decide(T({ commune: 'Ville-Lointaine' }), FAR, rules), { verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km' });
});

test('decide: terrain oui is not enough when the profile refuses terrain', () => {
  const r = { ...rules, terrain: { region: 'Région X', accepte: false } };
  assert.equal(decide(T({ terrain_region: 'oui' }), FAR, r).verdict, 'ecarte');
});

test('parisNoonIso is DST-aware', () => {
  assert.equal(parisNoonIso('2026-12-04'), '2026-12-04T11:00:00.000Z');
  assert.equal(parisNoonIso('2026-07-14'), '2026-07-14T10:00:00.000Z');
  assert.equal(parisNoonIso('nope'), null);
});

// ---- CLI ----
const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-11-24 | Alpha | Poste 1 | 4.5/5 | Evaluated | ❌ | [1](reports/001-a.md) | x |
| 2 | 2026-11-25 | Beta | Poste 2 | 4.1/5 | Evaluated | ❌ | [2](reports/002-b.md) | x |
| 3 | 2026-11-26 | Gamma | Poste 3 | 4.2/5 | Evaluated | ❌ | [3](reports/003-c.md) | x |
| 4 | 2026-11-27 | Delta | Poste 4 | 4.2/5 | Evaluated | ❌ | [4](reports/004-d.md) | x |
| 5 | 2026-11-27 | Epsilon | Poste 5 | 4.2/5 | Applied | ❌ | [5](reports/005-e.md) | x |
`;

function setup({ profile = PROFILE, items = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tri-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(root, 'config', 'profile.yml'), profile);
  const geo = { 'commune:bourg-exemple': NEAR, 'commune:ville-lointaine': FAR };
  writeFileSync(join(root, 'data', 'geocache.json'), JSON.stringify({ schema: 1, items: Object.fromEntries(Object.entries(geo).map(([k, v]) => [k, { ...v, label: k, at: '2026-12-01T00:00:00.000Z' }])) }));
  writeFileSync(join(root, 'data', 'cap-offres.json'), JSON.stringify({ schema: 1, items }));
  return root;
}
const tri = (o) => ({ famille: null, metier: null, commune: null, terrain_region: null, verdict: null, raison: null, at: null, par_candidat: null, ...o });
const cleanEnv = (root) => {
  const e = { ...process.env, CAREER_OPS_ROOT: root };
  for (const k of ['CAREER_OPS_TRACKER', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE']) delete e[k];
  return e;
};
const run = (root, ...args) => {
  const r = spawnSync('node', ['extensions/agents/tri.mjs', 'run', '--offline', ...args], { cwd: REPO, env: cleanEnv(root), encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
};
const reg = (root) => JSON.parse(readFileSync(join(root, 'data', 'cap-offres.json'), 'utf8'));

test('CLI: verdicts, sans_tri, geocoding failure', () => {
  const root = setup({ items: {
    1: { tri: tri({ famille: 'Famille A', commune: 'Bourg-Exemple', terrain_region: 'non' }) },
    2: { tri: tri({ famille: 'Famille A', commune: 'Ville-Lointaine', terrain_region: 'non' }) },
    3: { tri: tri({ famille: 'Famille A', commune: 'Absente-Du-Cache', terrain_region: 'non' }) },
    4: { tri: tri() },
  } });
  try {
    const { code, out } = run(root);
    assert.equal(code, 0);
    assert.deepEqual(out, { garde: [1], a_verifier: [3], ecarte: [2], sans_tri: [4], geocodage_echec: true });
    const r = reg(root);
    assert.equal(r.items['2'].tri.raison, 'Hors zone : Ville-Lointaine, 105 km');
    assert.equal(r.items['3'].tri.raison, 'Lieu à situer : Absente-Du-Cache');
    assert.ok(r.items['1'].first_seen_at);
    assert.equal(r.items['5'], undefined, 'non-Evaluated rows are left alone');
    assert.equal(run(root, '--num', '1').out.garde.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: par_candidat is never touched and wins', () => {
  const root = setup({ items: { 2: { tri: tri({ famille: 'Famille A', commune: 'Ville-Lointaine', terrain_region: 'non', par_candidat: { verdict: 'garde', at: '2026-12-03T08:00:00.000Z' } }) } } });
  try {
    const { out } = run(root, '--num', '2');
    assert.deepEqual(out.garde, [2]);
    const t = reg(root).items['2'].tri;
    assert.equal(t.verdict, 'ecarte');
    assert.deepEqual(t.par_candidat, { verdict: 'garde', at: '2026-12-03T08:00:00.000Z' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: --backfill dates first_seen_at, an existing one stays', () => {
  const root = setup({ items: { 2: { first_seen_at: '2026-12-01T05:00:00.000Z' } } });
  try {
    run(root, '--backfill');
    const r = reg(root);
    assert.equal(r.items['1'].first_seen_at, '2026-11-24T11:00:00.000Z');
    assert.equal(r.items['2'].first_seen_at, '2026-12-01T05:00:00.000Z');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: invalid cap_tri exits 2, bad usage exits 1', () => {
  const root = setup({ profile: 'cap:\n  routine_heure: "07:00"\n' });
  try {
    const r = run(root);
    assert.equal(r.code, 2);
    assert.deepEqual(r.out, { error: 'cap_tri absent ou invalide dans config/profile.yml' });
    assert.equal(run(root, '--bogus').code, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('terrain inconnu without a terrain block asks about "ta région"; region is capped at 60', () => {
  const bare = readTriRules(PROFILE.replace(/  terrain:.*\n/, ''));
  assert.equal(bare.terrain.region, null);
  assert.equal(decide(T({ terrain_region: 'inconnu' }), FAR, bare).raison, 'Poste de terrain : le secteur couvre-t-il ta région ?');
  assert.equal(readTriRules(PROFILE.replace('Région X', 'R'.repeat(61))).terrain.region, null);
});

test('decide: distance exactly equal to rayon_km is garde', () => {
  const km = haversineKm(rules.reference, FAR);
  assert.equal(decide(T(), FAR, { ...rules, rayon_km: km }).verdict, 'garde');
});

test('CLI: a row decided by famille does not geocode', () => {
  const root = setup({ items: { 1: { tri: tri({ famille: 'autre', metier: 'Autre', commune: 'Absente-Du-Cache' }) } } });
  try {
    const { out } = run(root, '--num', '1');
    assert.deepEqual(out, { garde: [], a_verifier: [], ecarte: [1], sans_tri: [], geocodage_echec: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runTri memoizes a failing geocode per commune and caches nothing', async () => {
  const fam = { famille: 'Famille A', commune: 'Panne-Sur-Reseau', terrain_region: 'non' };
  const root = setup({ items: { 1: { tri: tri(fam) }, 2: { tri: tri(fam) } } });
  const cache = join(root, 'data', 'geocache.json');
  const before = readFileSync(cache, 'utf8');
  let calls = 0;
  try {
    const out = await runTri(root, { fetchJson: async () => { calls++; throw new Error('down'); } });
    assert.equal(calls, 1);
    assert.deepEqual(out.a_verifier, [1, 2]);
    assert.equal(out.geocodage_echec, true);
    assert.equal(reg(root).items['2'].tri.raison, 'Lieu à situer : Panne-Sur-Reseau');
    assert.equal(readFileSync(cache, 'utf8'), before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: a second run keeps tri.at when verdict and reason are unchanged; a change moves it', () => {
  const OLD = '2026-09-01T06:00:00.000Z';
  const root = setup({ items: {
    2: { tri: tri({ famille: 'Famille A', commune: 'Ville-Lointaine', terrain_region: 'non', verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km', at: OLD }) },
    1: { tri: tri({ famille: 'Famille A', commune: 'Bourg-Exemple', terrain_region: 'non' }) },
  } });
  try {
    assert.equal(run(root).code, 0);
    const first = reg(root);
    assert.equal(first.items['2'].tri.at, OLD, 'unchanged verdict and reason keep the old date');
    const at1 = first.items['1'].tri.at;
    assert.ok(at1, 'a first verdict is dated');
    assert.equal(run(root).code, 0);
    const second = reg(root);
    assert.equal(second.items['2'].tri.at, OLD);
    assert.equal(second.items['1'].tri.at, at1, 'a second run with nothing changed keeps the first date');
    second.items['2'].tri.commune = 'Bourg-Exemple';
    writeFileSync(join(root, 'data', 'cap-offres.json'), JSON.stringify(second));
    assert.equal(run(root).code, 0);
    const t = reg(root).items['2'].tri;
    assert.equal(t.verdict, 'garde');
    assert.notEqual(t.at, OLD, 'a new verdict restarts the clock');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('CLI: a damaged registry is never overwritten: exit 3, error, file untouched', () => {
  const root = setup();
  const file = join(root, 'data', 'cap-offres.json');
  writeFileSync(file, '{"schema": 1, "items": {"1": ');
  try {
    const r = run(root);
    assert.equal(r.code, 3);
    assert.match(r.out.error, /data\/cap-offres\.json/);
    assert.equal(readFileSync(file, 'utf8'), '{"schema": 1, "items": {"1": ');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
