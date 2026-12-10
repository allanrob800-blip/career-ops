#!/usr/bin/env node
// The repair session's handle on data/corrections.json (lib/corrections.mjs), so it never writes inline JS.
//   add --file <json> → {"ok":true,"id"}: the entry is read from a JSON file (never from the command line):
//       {id, at, souci, cause, type, etat, pr, sha, resume, rechute}; a duplicate id is refused.
//   set --id <id> --etat en_service|a_valider|bloquee|annulee [--sha <sha>] [--pr <n>] → {"ok":true,"item"}
//       The id must be a correction id (c-, then 8 to 32 of [a-z0-9-]).
//   queue → {"ok":true,"items":[…]}: the page's dépannage requests waiting in data/depannage-a-faire.json
//       ({request_id, type: depanner|annuler_correction, souci | id, at}), queued by apply-requests.mjs.
//   queue-done --request <id> → {"ok":true,"removed":true|false,"left":n}: removes a handled request from the queue.
//       The id must be a plain request id ([A-Za-z0-9_-], 1 to 64), as the queue holds it.
// The Cap session is the only writer (no lock). `set` changes etat, and sets sha / pr; it cannot clear them back to null.
// A registry holding an item that fails validation is refused (the invalid ids or indexes are named), never rewritten.
// Errors: {"ok":false,"error":"…"} and exit 1; a damaged registry is refused and left untouched.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { readCorrectionsForWrite, writeCorrections, addCorrection, setCorrection, CORRECTION_ETATS } from './lib/corrections.mjs';
import { readQueue, writeQueue, dequeue, REQUEST_ID } from './lib/depannage-queue.mjs';

const FLAGS = { add: ['file'], set: ['id', 'etat', 'sha', 'pr'], queue: [], 'queue-done': ['request'] };
const PLAIN_ID = /^c-[a-z0-9-]{8,32}$/;

function parseFlags(cmd, args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (!name || !FLAGS[cmd].includes(name) || name in out || i + 1 >= args.length) throw new Error(`bad argument: ${args[i]}`);
    out[name] = args[++i];
  }
  return out;
}

function readQueueOrThrow(root) {
  try { return readQueue(root); } catch (e) {
    throw new Error(`cannot read data/depannage-a-faire.json: ${e.message} (file left untouched)`);
  }
}

function readRegistry(root) {
  try { return readCorrectionsForWrite(root); } catch (e) {
    throw new Error(`cannot read data/corrections.json: ${e.message} (file left untouched)`);
  }
}

export function runCommand(root, cmd, args) {
  if (!Object.hasOwn(FLAGS, cmd)) throw new Error('usage: add --file JSON | set --id ID --etat E [--sha S] [--pr N] | queue | queue-done --request ID');
  const f = parseFlags(cmd, args);
  if (cmd === 'queue') return { ok: true, items: readQueueOrThrow(root).items };
  if (cmd === 'queue-done') {
    if (f.request === undefined || !REQUEST_ID.test(f.request)) throw new Error('--request is required: a request id ([A-Za-z0-9_-], 1 to 64)');
    const doc = readQueueOrThrow(root);
    const removed = dequeue(doc, f.request);
    if (removed) writeQueue(root, doc);
    return { ok: true, removed, left: doc.items.length };
  }
  if (cmd === 'add') {
    if (f.file === undefined) throw new Error('--file is required');
    let item;
    try { item = JSON.parse(readFileSync(resolve(f.file), 'utf8')); } catch (e) { throw new Error(`cannot read --file: ${e.message}`); }
    const doc = readRegistry(root);
    addCorrection(doc, item);
    writeCorrections(root, doc);
    return { ok: true, id: item.id };
  }
  if (f.id === undefined || !PLAIN_ID.test(f.id)) throw new Error('--id is required: a correction id (c-, then 8 to 32 of [a-z0-9-])');
  if (!CORRECTION_ETATS.includes(f.etat)) throw new Error(`--etat must be one of ${CORRECTION_ETATS.join(', ')}`);
  const patch = { etat: f.etat };
  if (f.sha !== undefined) patch.sha = f.sha;
  if (f.pr !== undefined) {
    if (!/^[1-9]\d*$/.test(f.pr)) throw new Error('--pr must be an integer > 0');
    patch.pr = Number(f.pr);
  }
  const doc = readRegistry(root);
  setCorrection(doc, f.id, patch);
  writeCorrections(root, doc);
  return { ok: true, item: doc.items.find((x) => x.id === f.id) };
}

if (isMainModule(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    process.stdout.write(`${JSON.stringify(runCommand(getCareerOpsRoot(), cmd, rest))}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: e.message })}\n`);
    process.exit(1);
  }
}
