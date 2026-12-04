// data/cap-offres.json: { schema: 1, items: { "<tracker num>": Item } }, the per-row registry of Cap (tri du matin,
// première apparition, doublons, revérification). Item:
//   { first_seen_at, tri: { famille, metier, commune, terrain_region, verdict, raison, at, par_candidat }, doublon_de, verifiee_at }
// A read never throws: an invalid file gives an empty registry, an invalid item is dropped, an invalid field is null.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const SCHEMA = 1;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const VERDICTS = ['garde', 'a_verifier', 'ecarte'];
const TERRAIN = ['oui', 'non', 'inconnu'];
export const MAX_TEXT = 80;
export const MAX_RAISON = 120;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const capOffresPath = (root) => join(root, 'data', 'cap-offres.json');

/** Trimmed, whitespace-collapsed text of 1..max characters, else null. */
export function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s.length > 0 && s.length <= max ? s : null;
}
export const isoOrNull = (v) => (typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const numOrNull = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const oneOf = (v, list) => (list.includes(v) ? v : null);

function readParCandidat(v) {
  if (!isObj(v)) return null;
  const verdict = oneOf(v.verdict, ['garde', 'ecarte']);
  const at = isoOrNull(v.at);
  return verdict && at ? { verdict, at } : null;
}

function blankTri() {
  return { famille: null, metier: null, commune: null, terrain_region: null, verdict: null, raison: null, at: null, par_candidat: null };
}

function readItem(v) {
  const t = isObj(v.tri) ? v.tri : {};
  return {
    first_seen_at: isoOrNull(v.first_seen_at),
    tri: {
      famille: cleanText(t.famille, MAX_TEXT),
      metier: cleanText(t.metier, MAX_TEXT),
      commune: cleanText(t.commune, MAX_TEXT),
      terrain_region: oneOf(t.terrain_region, TERRAIN),
      verdict: oneOf(t.verdict, VERDICTS),
      raison: cleanText(t.raison, MAX_RAISON),
      at: isoOrNull(t.at),
      par_candidat: readParCandidat(t.par_candidat),
    },
    doublon_de: numOrNull(v.doublon_de),
    verifiee_at: isoOrNull(v.verifiee_at),
  };
}

/** The registry in {root}/data/cap-offres.json; absent, unreadable or invalid gives {schema: 1, items: {}}. */
export function readCapOffres(root) {
  const empty = { schema: SCHEMA, items: {} };
  let doc;
  try { doc = JSON.parse(readFileSync(capOffresPath(root), 'utf8')); } catch { return empty; }
  if (!isObj(doc) || doc.schema !== SCHEMA || !isObj(doc.items)) return empty;
  const items = {};
  for (const [k, v] of Object.entries(doc.items)) {
    if (!/^[1-9]\d*$/.test(k) || !isObj(v)) continue;
    items[k] = readItem(v);
  }
  return { schema: SCHEMA, items };
}

/** Writes the registry atomically: a temporary file beside it, then a rename over it. Throws on another shape. */
export function writeCapOffres(root, reg) {
  if (!isObj(reg) || reg.schema !== SCHEMA || !isObj(reg.items)) throw new Error(`cap offres must be {schema: ${SCHEMA}, items: {}}`);
  const file = capOffresPath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(reg, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The verdict that counts: the candidate's choice if any, else the tri's, else null. */
export function effectiveVerdict(item) {
  return item?.tri?.par_candidat?.verdict ?? item?.tri?.verdict ?? null;
}

/** The item of a tracker number, created blank (all fields null) and inserted in reg when absent. */
export function itemOf(reg, num) {
  const key = String(num);
  if (!reg.items[key]) reg.items[key] = { first_seen_at: null, tri: blankTri(), doublon_de: null, verifiee_at: null };
  return reg.items[key];
}
