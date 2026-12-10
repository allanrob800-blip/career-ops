#!/usr/bin/env node
// The Cap session's handle on data/cap-analyses.json (lib/cap-analyses.mjs), so it never writes inline JS.
//   set --id <request id> --state en_attente|en_cours|faite|texte_requis|refusee [--num N] [--raison "…"]
//       → {"ok":true,"id","state","num","raison"}
//   list [--state S] [--text-dir <dir>]
//       → {"items":[{id, url, state, requested_at, num, raison, has_text, url_file?, text_file?}]}, oldest request first.
//       The posting text never goes to stdout. With --text-dir, each listed item gets <dir>/<id>.url (its URL) and, when it
//       has a text, <dir>/<id>.txt (the text as pasted): the session passes them to its commands as files, never inline.
//       An id that is not a plain name ([A-Za-z0-9_-], 1 to 128) gets no file (url_file and text_file null).
// Errors: {"ok":false,"error":"…"} and exit 1; a damaged registry is refused and left untouched.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { readCapAnalyses, writeCapAnalyses, setAnalyseState, ANALYSE_STATES } from './lib/cap-analyses.mjs';

const FLAGS = { set: ['id', 'state', 'num', 'raison'], list: ['state', 'text-dir'] };
const MAX_RAISON = 200;
const PLAIN_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CONTROL = /[\u0000-\u001F\u007F]/;

function parseFlags(cmd, args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (!name || !FLAGS[cmd].includes(name) || i + 1 >= args.length || name in out) throw new Error(`bad argument: ${args[i]}`);
    out[name] = args[++i];
  }
  return out;
}

function readRegistry(root) {
  try { return readCapAnalyses(root); } catch (e) {
    throw new Error(`cannot read data/cap-analyses.json: ${e.message} (file left untouched)`);
  }
}

function checkState(state) {
  if (!ANALYSE_STATES.includes(state)) throw new Error(`--state must be one of ${ANALYSE_STATES.join(', ')}`);
  return state;
}

export function runCommand(root, cmd, args) {
  if (!FLAGS[cmd]) throw new Error('usage: set --id ID --state S [--num N] [--raison T] | list [--state S] [--text-dir DIR]');
  const f = parseFlags(cmd, args);
  if (cmd === 'set') {
    if (f.id === undefined) throw new Error('--id is required');
    checkState(f.state);
    const change = { state: f.state };
    if (f.num !== undefined) {
      if (!/^[1-9]\d*$/.test(f.num)) throw new Error('--num must be an integer > 0');
      change.num = Number(f.num);
    }
    if (f.raison !== undefined) {
      const r = f.raison.trim();
      if (!r || r.length > MAX_RAISON || CONTROL.test(r)) throw new Error(`--raison must be 1 to ${MAX_RAISON} characters on one line`);
      change.raison = r;
    }
    const doc = readRegistry(root);
    setAnalyseState(doc, f.id, change);
    writeCapAnalyses(root, doc);
    const it = doc.items[f.id];
    return { ok: true, id: f.id, state: it.state, num: it.num, raison: it.raison };
  }
  if (f.state !== undefined) checkState(f.state);
  const doc = readRegistry(root);
  const entries = Object.entries(doc.items)
    .filter(([, it]) => f.state === undefined || it.state === f.state)
    .sort(([ia, a], [ib, b]) => (Date.parse(a.requested_at) - Date.parse(b.requested_at)) || (ia < ib ? -1 : ia > ib ? 1 : 0));
  const dir = f['text-dir'] === undefined ? null : resolve(f['text-dir']);
  if (dir) mkdirSync(dir, { recursive: true });
  const items = entries.map(([id, it]) => {
    const out = { id, url: it.url, state: it.state, requested_at: it.requested_at, num: it.num, raison: it.raison, has_text: it.text !== null };
    if (!dir) return out;
    out.url_file = null;
    out.text_file = null;
    if (!PLAIN_ID.test(id)) return out;
    out.url_file = join(dir, `${id}.url`);
    writeFileSync(out.url_file, it.url);
    if (it.text !== null) {
      out.text_file = join(dir, `${id}.txt`);
      writeFileSync(out.text_file, it.text);
    }
    return out;
  });
  return { items };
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
