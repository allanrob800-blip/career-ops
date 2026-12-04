// data/prep-requests.json: { schema: 1, items: { "<tracker num>": { requested_at: ISO } } }, the « Préparer le
// dossier » requests of the candidate. Read by the dashboard snapshot (export.mjs) and by select-for-prep.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = 1;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const prepRequestsPath = (root) => join(root, 'data', 'prep-requests.json');

/**
 * The store in {root}/data/prep-requests.json. An absent, unreadable or invalid file gives {schema: 1, items: {}};
 * an invalid entry (key not a tracker number, requested_at not an ISO date) is dropped.
 */
export function readPrepRequests(root) {
  const empty = { schema: SCHEMA, items: {} };
  let doc;
  try { doc = JSON.parse(readFileSync(prepRequestsPath(root), 'utf8')); } catch { return empty; }
  if (!isObj(doc) || doc.schema !== SCHEMA || !isObj(doc.items)) return empty;
  const items = {};
  for (const [k, v] of Object.entries(doc.items)) {
    if (!/^[1-9]\d*$/.test(k) || !isObj(v)) continue;
    if (typeof v.requested_at !== 'string' || !ISO.test(v.requested_at) || Number.isNaN(Date.parse(v.requested_at))) continue;
    items[k] = { requested_at: v.requested_at };
  }
  return { schema: SCHEMA, items };
}
