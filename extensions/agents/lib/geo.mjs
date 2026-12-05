// Distances and commune geocoding for Cap. Only a commune name leaves the machine (Géoplateforme geocoder); successes are cached
// in {root}/data/geocache.json: { schema: 1, items: { "commune:<norm>": { lat, lon, label, at } } }.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { getCareerOpsRoot } from '../../../path-resolver.mjs';

const SCHEMA = 1;
const MIN_SCORE = 0.6;
const API = 'https://data.geopf.fr/geocodage/search';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCoord = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

export const geocachePath = (root) => join(root, 'data', 'geocache.json');

/** Great-circle distance in km between two {lat, lon} points. */
export function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Lowercase, no accents, no "(35)" code, no Cedex token, no trailing arrondissement, single spaces; hyphens kept. */
export function normCommune(name) {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/^\s*cedex\b\s*\d*\s+/, '')
    .replace(/\s+cedex(?:\s+\d+)?\s*$/, '')
    .replace(/\s+\d{1,2}\s?(?:er|e|eme)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function readCache(root) {
  try {
    const j = JSON.parse(readFileSync(geocachePath(root), 'utf8'));
    if (isObj(j) && j.schema === SCHEMA && isObj(j.items)) return j;
  } catch { /* absent or invalid: start empty */ }
  return { schema: SCHEMA, items: {} };
}

function writeCache(root, cache) {
  const file = geocachePath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(cache, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

async function defaultFetchJson(url, opts) {
  const { fetchJson } = await import('../../../providers/_http.mjs');
  return fetchJson(url, opts);
}

/** { coords: {lat, lon, label} | null, source: 'cache' | 'api' | 'erreur' | 'introuvable' }. Only a success is cached. */
export async function geocodeCommune(name, { root = getCareerOpsRoot(), fetchJson = defaultFetchJson, offline = false } = {}) {
  const norm = normCommune(name);
  if (!norm) return { coords: null, source: 'introuvable' };
  const key = `commune:${norm}`;
  const cache = readCache(root);
  const hit = cache.items[key];
  if (isObj(hit) && isCoord(hit.lat, hit.lon)) {
    return { coords: { lat: hit.lat, lon: hit.lon, label: typeof hit.label === 'string' ? hit.label : name }, source: 'cache' };
  }
  if (offline) return { coords: null, source: 'erreur' };
  let res;
  try {
    res = await fetchJson(`${API}?q=${encodeURIComponent(name)}&index=address&type=municipality&limit=1`);
  } catch {
    return { coords: null, source: 'erreur' };
  }
  const f = res?.features?.[0];
  const [lon, lat] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
  if (!(f?.properties?.score >= MIN_SCORE) || !isCoord(lat, lon)) return { coords: null, source: 'introuvable' };
  const label = typeof f.properties.label === 'string' && f.properties.label ? f.properties.label : name;
  const coords = { lat, lon, label };
  try {
    cache.items[key] = { lat, lon, label, at: new Date().toISOString() };
    writeCache(root, cache);
  } catch { /* an unwritable cache must not lose the answer */ }
  return { coords, source: 'api' };
}
