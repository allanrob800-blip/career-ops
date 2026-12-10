// data/cap-analyses.json: { schema: 1, items: { "<request id>": { url, text, requested_at, state, num, raison } } }, the
// « Analyser cette offre » requests of the candidate (the page's `analyser` request, applied by apply-requests and
// worked off by the Cap session). The key is the id of the request document. Read by the dashboard snapshot (export.mjs).
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const SCHEMA = 1;
export const ANALYSE_STATES = ['en_attente', 'en_cours', 'faite', 'texte_requis', 'refusee'];
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const capAnalysesPath = (root) => join(root, 'data', 'cap-analyses.json');

/**
 * The registry in {root}/data/cap-analyses.json. An absent file gives {schema: 1, items: {}}; an unreadable one (invalid
 * JSON, another shape) throws, so a damaged file is never overwritten by mistake. A malformed item is dropped.
 */
export function readCapAnalyses(root) {
  let text;
  try { text = readFileSync(capAnalysesPath(root), 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { schema: SCHEMA, items: {} };
    throw e;
  }
  const doc = JSON.parse(text);
  if (!isObj(doc) || doc.schema !== SCHEMA || !isObj(doc.items)) throw new Error(`cap-analyses.json must be {schema: ${SCHEMA}, items: {}}`);
  const items = {};
  for (const [id, v] of Object.entries(doc.items)) {
    if (!isObj(v) || typeof v.url !== 'string' || !ANALYSE_STATES.includes(v.state)) continue;
    if (typeof v.requested_at !== 'string' || !ISO.test(v.requested_at) || Number.isNaN(Date.parse(v.requested_at))) continue;
    items[id] = {
      url: v.url,
      text: typeof v.text === 'string' ? v.text : null,
      requested_at: v.requested_at,
      state: v.state,
      num: Number.isInteger(v.num) && v.num > 0 ? v.num : null,
      raison: typeof v.raison === 'string' ? v.raison : null,
    };
  }
  return { schema: SCHEMA, items };
}

/** Writes the registry atomically: a temporary file beside it, then a rename over it. Throws on another shape. */
export function writeCapAnalyses(root, doc) {
  if (!isObj(doc) || doc.schema !== SCHEMA || !isObj(doc.items)) throw new Error(`cap analyses must be {schema: ${SCHEMA}, items: {}}`);
  const file = capAnalysesPath(root);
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

/**
 * Sets the state of item `id` (and its num / raison when given; the others are kept). Returns the registry, changed in place.
 * Throws on an unknown id or state.
 */
export function setAnalyseState(doc, id, { state, num, raison } = {}) {
  if (!isObj(doc) || !isObj(doc.items) || !Object.hasOwn(doc.items, id)) throw new Error(`no analysis ${id}`);
  if (!ANALYSE_STATES.includes(state)) throw new Error(`unknown analysis state ${state}`);
  const item = doc.items[id];
  item.state = state;
  if (num !== undefined) item.num = num;
  if (raison !== undefined) item.raison = raison;
  return doc;
}
