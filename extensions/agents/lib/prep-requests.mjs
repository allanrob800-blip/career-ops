// data/prep-requests.json:
//   { schema: 1, items: { "<tracker num>": { requested_at: ISO, force_unconfirmed?: boolean, force_url_key?: string } } },
// the « Préparer le dossier » requests of the candidate. force_unconfirmed: true is « Préparer quand même », an
// aggregator listing the candidate chose to prepare although it is not confirmed at the employer; force_url_key is the
// posting key (url-key.mjs postingKey) of the URL it was asked for, so the flag never carries over to another offer
// at the same tracker number. Read by the dashboard snapshot (export.mjs) and by select-for-prep.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const SCHEMA = 1;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const prepRequestsPath = (root) => join(root, 'data', 'prep-requests.json');

/**
 * The store in {root}/data/prep-requests.json. An absent, unreadable or invalid file gives {schema: 1, items: {}};
 * an invalid entry (key not a tracker number, requested_at not an ISO date) is dropped. force_unconfirmed is kept only
 * when it is a boolean, force_url_key only when it is a non-empty string; any other value is dropped (the entry stays).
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
    items[k] = {
      requested_at: v.requested_at,
      ...(typeof v.force_unconfirmed === 'boolean' ? { force_unconfirmed: v.force_unconfirmed } : {}),
      ...(typeof v.force_url_key === 'string' && v.force_url_key !== '' ? { force_url_key: v.force_url_key } : {}),
    };
  }
  return { schema: SCHEMA, items };
}

/** Writes the registry atomically: a temporary file beside it, then a rename over it. Throws on another shape. */
export function writePrepRequests(root, reg) {
  if (!isObj(reg) || reg.schema !== SCHEMA || !isObj(reg.items)) throw new Error(`prep requests must be {schema: ${SCHEMA}, items: {}}`);
  const file = prepRequestsPath(root);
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
