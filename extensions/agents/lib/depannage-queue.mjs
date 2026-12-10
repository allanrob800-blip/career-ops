// data/depannage-a-faire.json: { schema: 1, items: [{ request_id, type, souci | id, at }] }, the page's dépannage requests
// (depanner {souci}, annuler_correction {id}) that apply-requests.mjs marked applied and that the Cap session has not
// handled yet. apply-requests adds them (whoever applies the requests: the session or the routine); the session handles
// each one on its next wake (extensions/agents/depannage.md) and removes it (corrections.mjs queue-done). Only validated
// values go in. At most QUEUE_MAX items, one per request id. A damaged file is refused, never rewritten.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const SCHEMA = 1;
export const QUEUE_MAX = 20;
export const QUEUE_SOUCIS = ['routine_echec', 'routine_absente', 'donnees_anciennes'];
/** A request id as the session may pass it to `queue-done --request` (the page's ids are UUIDs). */
export const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CORRECTION_ID = /^c-[a-z0-9-]{8,32}$/;
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export const queuePath = (root) => join(root, 'data', 'depannage-a-faire.json');

/** The normalized item (only its own fields), or null when `v` is not a valid queue item. */
export function normalizeQueueItem(v) {
  if (!isObj(v) || typeof v.request_id !== 'string' || !REQUEST_ID.test(v.request_id)) return null;
  if (typeof v.at !== 'string' || !ISO_Z.test(v.at) || Number.isNaN(Date.parse(v.at))) return null;
  if (v.type === 'depanner') {
    return QUEUE_SOUCIS.includes(v.souci) ? { request_id: v.request_id, type: v.type, souci: v.souci, at: v.at } : null;
  }
  if (v.type === 'annuler_correction') {
    return typeof v.id === 'string' && CORRECTION_ID.test(v.id) ? { request_id: v.request_id, type: v.type, id: v.id, at: v.at } : null;
  }
  return null;
}

/**
 * The queue in {root}/data/depannage-a-faire.json. Absent file: an empty queue. Invalid JSON, another shape, more than
 * QUEUE_MAX items or an invalid item: throws (the file is never rewritten by mistake).
 */
export function readQueue(root) {
  let raw;
  try { raw = readFileSync(queuePath(root), 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { schema: SCHEMA, items: [] };
    throw e;
  }
  const doc = JSON.parse(raw);
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items)) throw new Error(`depannage-a-faire.json must be {schema: ${SCHEMA}, items: []}`);
  if (doc.items.length > QUEUE_MAX) throw new Error(`depannage-a-faire.json holds more than ${QUEUE_MAX} items`);
  const items = doc.items.map(normalizeQueueItem);
  const bad = items.map((it, i) => (it ? null : `#${i}`)).filter(Boolean);
  if (bad.length) throw new Error(`invalid items in depannage-a-faire.json: ${bad.join(', ')}`);
  return { schema: SCHEMA, items };
}

/** Writes the queue atomically: a temporary file beside it, then a rename over it. */
export function writeQueue(root, doc) {
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items) || doc.items.length > QUEUE_MAX
    || !doc.items.every((it) => normalizeQueueItem(it))) throw new Error('invalid dépannage queue');
  const file = queuePath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ schema: SCHEMA, items: doc.items.map(normalizeQueueItem) }, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Adds `item` to `doc` (changed in place). Returns 'added', or 'duplicate' when its request id is already queued (nothing
 * changes). Throws on an invalid item, and with code QUEUE_FULL when the queue already holds QUEUE_MAX items.
 */
export function enqueue(doc, item) {
  const it = normalizeQueueItem(item);
  if (!it) throw new Error('invalid dépannage queue item');
  if (doc.items.some((x) => x.request_id === it.request_id)) return 'duplicate';
  if (doc.items.length >= QUEUE_MAX) throw Object.assign(new Error('dépannage queue full'), { code: 'QUEUE_FULL' });
  doc.items.push(it);
  return 'added';
}

/** Removes the item of `requestId` from `doc` (changed in place); true when one was removed. */
export function dequeue(doc, requestId) {
  const n = doc.items.length;
  doc.items = doc.items.filter((x) => x.request_id !== requestId);
  return doc.items.length !== n;
}
