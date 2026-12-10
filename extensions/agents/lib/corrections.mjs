// data/corrections.json: { schema: 1, items: [{ id, at, souci, cause, type, etat, pr, sha, resume, rechute }] }, the repairs
// the dedicated Claude session made on its own (data, code, or something outside the project). Written by the session through
// corrections.mjs; read by the dashboard snapshot (export.mjs) and by apply-requests (annuler_correction, read-only).
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const SCHEMA = 1;
export const CORRECTION_TYPES = ['donnees', 'code', 'exterieur'];
export const CORRECTION_ETATS = ['en_service', 'a_valider', 'bloquee', 'annulee'];
export const MAX_TEXT = 200;
const ID = /^c-[a-z0-9-]{8,32}$/;
// `at` must say its zone (Z or an offset): a zone-less time would shift the Paris-day filter of the snapshot.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.length >= 1 && v.length <= MAX_TEXT && !CONTROL.test(v);

export const correctionsPath = (root) => join(root, 'data', 'corrections.json');

/** The normalized item, or null when `v` is not a valid correction. */
export function normalizeCorrection(v) {
  if (!isObj(v)) return null;
  if (typeof v.id !== 'string' || !ID.test(v.id)) return null;
  if (typeof v.at !== 'string' || !ISO.test(v.at) || Number.isNaN(Date.parse(v.at))) return null;
  if (!text(v.souci) || !text(v.cause) || !text(v.resume)) return null;
  if (!CORRECTION_TYPES.includes(v.type) || !CORRECTION_ETATS.includes(v.etat)) return null;
  const pr = v.pr === null || v.pr === undefined ? null : v.pr;
  if (pr !== null && !(Number.isInteger(pr) && pr > 0)) return null;
  const sha = v.sha === null || v.sha === undefined ? null : v.sha;
  if (sha !== null && !(typeof sha === 'string' && /^[0-9a-f]{7,64}$/.test(sha))) return null;
  if (typeof v.rechute !== 'boolean') return null;
  return { id: v.id, at: v.at, souci: v.souci, cause: v.cause, type: v.type, etat: v.etat, pr, sha, resume: v.resume, rechute: v.rechute };
}

/**
 * The registry in {root}/data/corrections.json. An absent file gives {schema: 1, items: []}; an unreadable one (invalid
 * JSON, another shape) throws, so a damaged file is never overwritten by mistake. A malformed item is dropped.
 */
export function readCorrections(root) {
  let raw;
  try { raw = readFileSync(correctionsPath(root), 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { schema: SCHEMA, items: [] };
    throw e;
  }
  const doc = JSON.parse(raw);
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items)) throw new Error(`corrections.json must be {schema: ${SCHEMA}, items: []}`);
  return { schema: SCHEMA, items: doc.items.map(normalizeCorrection).filter(Boolean) };
}

/**
 * The registry for a change: the raw items, unknown fields kept. Throws, naming the indexes (and ids) of the items that
 * would be dropped by readCorrections, so a write never erases an entry. Absent file: empty registry.
 */
export function readCorrectionsForWrite(root) {
  let raw;
  try { raw = readFileSync(correctionsPath(root), 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { schema: SCHEMA, items: [] };
    throw e;
  }
  const doc = JSON.parse(raw);
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items)) throw new Error(`corrections.json must be {schema: ${SCHEMA}, items: []}`);
  const bad = doc.items.map((it, i) => (normalizeCorrection(it) ? null : `#${i}${isObj(it) && typeof it.id === 'string' ? ` (${it.id.slice(0, 40)})` : ''}`)).filter(Boolean);
  if (bad.length) throw new Error(`invalid items would be lost: ${bad.join(', ')}`);
  return doc;
}

/** Writes the registry atomically: a temporary file beside it, then a rename over it. Throws on another shape. */
export function writeCorrections(root, doc) {
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items)) throw new Error(`corrections must be {schema: ${SCHEMA}, items: []}`);
  const file = correctionsPath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Adds a validated item to the registry (changed in place). Throws on an invalid item or a duplicate id. */
export function addCorrection(doc, item) {
  const it = normalizeCorrection(item);
  if (!it) throw new Error('invalid correction');
  if (doc.items.some((x) => x.id === it.id)) throw new Error(`correction ${it.id} already exists`);
  doc.items.push(it);
  return doc;
}

/** Changes etat / sha / pr of item `id` (the others are kept). Throws on an unknown id or an invalid value. */
export function setCorrection(doc, id, patch = {}) {
  const item = doc.items.find((x) => x.id === id);
  if (!item) throw new Error(`no correction ${id}`);
  const next = normalizeCorrection({ ...item, ...Object.fromEntries(Object.entries(patch).filter(([k, v]) => ['etat', 'sha', 'pr'].includes(k) && v !== undefined)) });
  if (!next) throw new Error('invalid correction change');
  Object.assign(item, next);
  return doc;
}
