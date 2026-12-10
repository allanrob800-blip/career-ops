import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readCapOffres, readCapOffresForWrite, writeCapOffres, effectiveVerdict, itemOf, capOffresPath } from '../lib/cap-offres.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cap-offres.mjs');
function run(root, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}
function withRoot(content, fn) {
  const root = mkdtempSync(join(tmpdir(), 'cap-offres-'));
  try {
    mkdirSync(join(root, 'data'));
    if (content !== null) writeFileSync(capOffresPath(root), typeof content === 'string' ? content : JSON.stringify(content));
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const EMPTY = { schema: 1, items: {} };

test('readCapOffres: absent, broken or foreign schema gives an empty registry', () => {
  withRoot(null, (r) => assert.deepEqual(readCapOffres(r), EMPTY));
  withRoot('{nope', (r) => assert.deepEqual(readCapOffres(r), EMPTY));
  withRoot({ schema: 2, items: { 1: {} } }, (r) => assert.deepEqual(readCapOffres(r), EMPTY));
});

test('readCapOffres: an invalid field becomes null, the others are kept; an invalid item is dropped', () => withRoot({
  schema: 1,
  items: {
    12: { first_seen_at: '2026-12-04T06:10:00.000Z', tri: { famille: 'Famille A', metier: 'Poste Test', commune: 'x'.repeat(200), terrain_region: 'non', verdict: 'peut-etre', raison: 'ok', at: '2026-12-04T06:12:00.000Z', par_candidat: null }, doublon_de: 3, verifiee_at: 'hier' },
    abc: { first_seen_at: null },
    7: 'oops',
  },
}, (r) => {
  const reg = readCapOffres(r);
  assert.deepEqual(Object.keys(reg.items), ['12']);
  const it = reg.items['12'];
  assert.equal(it.tri.verdict, null);
  assert.equal(it.tri.commune, null);
  assert.equal(it.tri.famille, 'Famille A');
  assert.equal(it.tri.metier, 'Poste Test');
  assert.equal(it.tri.terrain_region, 'non');
  assert.equal(it.tri.raison, 'ok');
  assert.equal(it.first_seen_at, '2026-12-04T06:10:00.000Z');
  assert.equal(it.doublon_de, 3);
  assert.equal(it.verifiee_at, null);
}));

test('effectiveVerdict: the candidate choice wins', () => {
  const at = '2026-12-04T08:00:00.000Z';
  assert.equal(effectiveVerdict({ tri: { verdict: 'ecarte', par_candidat: { verdict: 'garde', at } } }), 'garde');
  assert.equal(effectiveVerdict({ tri: { verdict: 'a_verifier', par_candidat: null } }), 'a_verifier');
  assert.equal(effectiveVerdict(undefined), null);
});

test('itemOf inserts a blank item once; writeCapOffres round-trips', () => withRoot(null, (r) => {
  const reg = readCapOffres(r);
  const it = itemOf(reg, 5);
  assert.equal(itemOf(reg, 5), it);
  assert.deepEqual(it, { first_seen_at: null, tri: { famille: null, metier: null, commune: null, terrain_region: null, verdict: null, raison: null, at: null, par_candidat: null }, doublon_de: null, verifiee_at: null });
  writeCapOffres(r, reg);
  assert.deepEqual(readCapOffres(r), reg);
}));

test('CLI set-tri writes the reading fields, resets the verdict and keeps par_candidat', () => {
  const par = { verdict: 'garde', at: '2026-12-04T08:00:00.000Z' };
  withRoot({ schema: 1, items: { 12: { first_seen_at: null, tri: { famille: 'autre', metier: null, commune: null, terrain_region: null, verdict: 'ecarte', raison: 'hors famille', at: '2026-12-03T06:00:00.000Z', par_candidat: par }, doublon_de: null, verifiee_at: null } } }, (r) => {
    const res = run(r, ['set-tri', '--num', '12', '--famille', 'Famille A', '--commune', 'Bourg-Exemple', '--terrain', 'non']);
    assert.deepEqual([res.code, res.out], [0, { ok: true }]);
    const t = readCapOffres(r).items['12'].tri;
    assert.equal(t.famille, 'Famille A');
    assert.equal(t.commune, 'Bourg-Exemple');
    assert.equal(t.metier, null);
    assert.equal(t.terrain_region, 'non');
    assert.deepEqual([t.verdict, t.raison, t.at], [null, null, null]);
    assert.deepEqual(t.par_candidat, par);
  });
});

test('CLI doublon and verifiee', () => withRoot(null, (r) => {
  assert.equal(run(r, ['doublon', '--num', '5', '--of', '3']).code, 0);
  assert.equal(readCapOffres(r).items['5'].doublon_de, 3);
  assert.equal(run(r, ['verifiee', '--num', '5', '--at', '2026-12-04T07:00:00.000Z']).code, 0);
  assert.equal(readCapOffres(r).items['5'].verifiee_at, '2026-12-04T07:00:00.000Z');
  assert.equal(run(r, ['verifiee', '--num', '5']).code, 0);
  assert.ok(readCapOffres(r).items['5'].verifiee_at);
}));

test('CLI rejects bad input with code 1 and an error', () => withRoot(null, (r) => {
  for (const args of [
    ['doublon', '--num', '3', '--of', '3'],
    ['doublon', '--num', '0', '--of', '3'],
    ['set-tri', '--num', '1', '--famille', 'autre', '--terrain', 'peut-etre'],
    ['set-tri', '--num', '1', '--terrain', 'oui'],
    ['verifiee', '--num', '1', '--at', 'hier'],
    ['nope'],
  ]) {
    const res = run(r, args);
    assert.equal(res.code, 1, args.join(' '));
    assert.equal(res.out.ok, false);
    assert.ok(res.out.error);
  }
}));

test('readCapOffresForWrite: absent gives an empty registry; a damaged or foreign file throws', () => {
  withRoot(null, (r) => assert.deepEqual(readCapOffresForWrite(r), EMPTY));
  withRoot({ schema: 1, items: { 3: { first_seen_at: '2026-12-04T06:10:00.000Z' } } }, (r) => assert.deepEqual(readCapOffresForWrite(r), readCapOffres(r)));
  for (const bad of ['{nope', '', '[]', JSON.stringify({ schema: 2, items: {} }), JSON.stringify({ schema: 1, items: [] })]) {
    withRoot(bad, (r) => assert.throws(() => readCapOffresForWrite(r), /data\/cap-offres\.json/, bad));
  }
});

test('CLI refuses to write over a damaged registry: exit 1, clear error, file untouched', () => withRoot('{"schema": 1, "items": {"4": {', (r) => {
  for (const args of [['verifiee', '--num', '5'], ['doublon', '--num', '5', '--of', '3'], ['set-tri', '--num', '5', '--famille', 'autre', '--terrain', 'non']]) {
    const res = run(r, args);
    assert.equal(res.code, 1, args.join(' '));
    assert.equal(res.out.ok, false);
    assert.match(res.out.error, /data\/cap-offres\.json/);
    assert.equal(readFileSync(capOffresPath(r), 'utf8'), '{"schema": 1, "items": {"4": {');
  }
}));

test('cap-offres garder sets par_candidat garde', () => {
  const tri = { famille: 'autre', metier: null, commune: null, terrain_region: 'non', verdict: 'ecarte', raison: 'hors famille', at: '2026-12-03T06:00:00.000Z', par_candidat: { verdict: 'ecarte', at: '2026-12-03T07:00:00.000Z' } };
  withRoot({ schema: 1, items: { 12: { first_seen_at: null, tri, doublon_de: null, verifiee_at: null } } }, (r) => {
    const res = run(r, ['garder', '--num', '12', '--at', '2026-12-10T09:00:00.000Z']);
    assert.deepEqual([res.code, res.out], [0, { ok: true }]);
    const t = readCapOffres(r).items['12'].tri;
    assert.deepEqual(t.par_candidat, { verdict: 'garde', at: '2026-12-10T09:00:00.000Z' });
    assert.deepEqual([t.famille, t.verdict, t.raison], ['autre', 'ecarte', 'hors famille']);
    assert.equal(effectiveVerdict(readCapOffres(r).items['12']), 'garde');
  });
  withRoot(null, (r) => {
    assert.equal(run(r, ['garder', '--num', '7']).code, 0);
    const p = readCapOffres(r).items['7'].tri.par_candidat;
    assert.equal(p.verdict, 'garde');
    assert.ok(!Number.isNaN(Date.parse(p.at)));
    for (const args of [['garder'], ['garder', '--num', '0'], ['garder', '--num', '7', '--at', 'hier'], ['garder', '--num', '7', '--of', '3']]) {
      const res = run(r, args);
      assert.equal(res.code, 1, args.join(' '));
      assert.equal(res.out.ok, false);
    }
  });
  withRoot('{"schema": 1, "items": {"4": {', (r) => {
    const res = run(r, ['garder', '--num', '5']);
    assert.equal(res.code, 1);
    assert.match(res.out.error, /data\/cap-offres\.json/);
  });
});
