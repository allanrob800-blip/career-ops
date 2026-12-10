import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { haversineKm, normCommune, geocodeCommune } from '../lib/geo.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'geo.mjs');
function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'geo-'));
  return Promise.resolve(fn(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}
const cachePath = (root) => join(root, 'data', 'geocache.json');
const feature = (score, lon = -0.5, lat = 47.55) => ({ features: [{ properties: { score, label: 'Saint-Éxemple' }, geometry: { coordinates: [lon, lat] } }] });

test('haversineKm: Villeville-like distance', () => {
  const d = haversineKm({ lat: 47.5, lon: -0.5 }, { lat: 48.445, lon: -0.5 });
  assert.ok(d > 104.5 && d < 105.5, String(d));
  assert.equal(haversineKm({ lat: 1, lon: 1 }, { lat: 1, lon: 1 }), 0);
});

test('normCommune', () => {
  assert.equal(normCommune('  Saint-Éxemple (99) '), 'saint-exemple');
  assert.equal(normCommune('Ville-Exemple 2e'), 'ville-exemple');
  assert.equal(normCommune('Villeville 1er'), 'villeville');
  assert.equal(normCommune('Villeville Cedex 03'), 'villeville');
  assert.equal(normCommune('Villeville CEDEX'), 'villeville');
  assert.equal(normCommune('Cedex Villeville'), 'villeville');
  assert.equal(normCommune('Saint  Éxemple'), 'saint exemple');
  assert.equal(normCommune(42), '');
});

test('geocodeCommune: api then cache, coordinates [lon, lat] inverted', () => withRoot(async (root) => {
  let calls = 0; let url;
  const fetchJson = async (u) => { calls++; url = u; return feature(0.9); };
  const r1 = await geocodeCommune('Saint-Éxemple', { root, fetchJson });
  assert.equal(r1.source, 'api');
  assert.deepEqual(r1.coords, { lat: 47.55, lon: -0.5, label: 'Saint-Éxemple' });
  assert.equal(url, 'https://data.geopf.fr/geocodage/search?q=Saint-%C3%89xemple&index=address&type=municipality&limit=1');
  const file = JSON.parse(readFileSync(cachePath(root), 'utf8'));
  assert.equal(file.schema, 1);
  assert.equal(file.items['commune:saint-exemple'].lat, 47.55);
  const r2 = await geocodeCommune('saint-exemple (99)', { root, fetchJson });
  assert.equal(r2.source, 'cache');
  assert.deepEqual(r2.coords, r1.coords);
  assert.equal(calls, 1);
}));

test('geocodeCommune: low score and empty features are introuvable, not cached', () => withRoot(async (root) => {
  assert.equal((await geocodeCommune('Villeville', { root, fetchJson: async () => feature(0.4) })).source, 'introuvable');
  const r = await geocodeCommune('Villeville', { root, fetchJson: async () => ({ features: [] }) });
  assert.equal(r.source, 'introuvable');
  assert.equal(r.coords, null);
  assert.equal(existsSync(cachePath(root)), false);
}));

test('geocodeCommune: network error and offline give erreur, nothing cached', () => withRoot(async (root) => {
  const r = await geocodeCommune('Villeville', { root, fetchJson: async () => { throw new Error('refused'); } });
  assert.deepEqual(r, { coords: null, source: 'erreur' });
  let calls = 0;
  const o = await geocodeCommune('Villeville', { root, offline: true, fetchJson: async () => { calls++; return feature(0.9); } });
  assert.equal(o.source, 'erreur');
  assert.equal(calls, 0);
  assert.equal(existsSync(cachePath(root)), false);
}));

test('geocodeCommune: HTTP 429 is erreur, nothing cached', () => withRoot(async (root) => {
  const fetchJson = async () => { throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: '1' }); };
  assert.deepEqual(await geocodeCommune('Villeville', { root, fetchJson }), { coords: null, source: 'erreur' });
  assert.equal(existsSync(cachePath(root)), false);
}));

test('geocodeCommune: offline still serves the cache; corrupt cache is ignored', () => withRoot(async (root) => {
  await geocodeCommune('Villeville', { root, fetchJson: async () => feature(0.9) });
  assert.equal((await geocodeCommune('Villeville', { root, offline: true })).source, 'cache');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(cachePath(root), '{nope');
  assert.equal((await geocodeCommune('Villeville', { root, fetchJson: async () => feature(0.9) })).source, 'api');
}));

test('CLI: bad usage exits 1; offline commune prints JSON and exits 0', () => withRoot((root) => {
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  assert.equal(spawnSync(process.execPath, [CLI], { env, encoding: 'utf8' }).status, 1);
  assert.equal(spawnSync(process.execPath, [CLI, 'commune'], { env, encoding: 'utf8' }).status, 1);
  const r = spawnSync(process.execPath, [CLI, 'commune', 'Villeville', '--offline'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).source, 'erreur');
}));
