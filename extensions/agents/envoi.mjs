#!/usr/bin/env node
// The sender's command line (spec « Session d'envoi »): works through the queue of data/envois.json, inspects a form and
// lists the sources. It submits nothing (the click is added by a later task). Prints one JSON object on the standard output.
//   start                                  the oldest `demande` becomes `en_cours` → {num, request_id} or {num: null}
//   inspect --num N --out <dir>            describes the form of an `en_cours` entry → <dir>/inspection.json
//   reveal  --num N --out <dir>            does the one preliminary step the last inspection found, then describes the form
//   sources --num N                        the sources the form may be filled from (no personal contact data shown)
//   fail    --num N --code verrou|refus_session|quota|delai
//   expire  [--now ISO]                    `demande` older than 24 hours → `a_la_main` (trop_ancienne)
//   list    [--state <état>]               the most recent entry of each dossier
//   proof   --num N --upload <file>        the two uploaded screenshots (before, after) of the most recent entry
// Exit codes: 0 done, 1 usage or unreadable registry (nothing is written), 3 refused (transition, state).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import {
  readEnvoisForWrite, writeEnvois, setEnvoi, setProof, latestFor, normalizeEnvoi, ENVOI_STATES, TTL_HOURS,
} from './lib/envois.mjs';
import { inspectOffer } from './lib/envoi/inspect.mjs';
import { excludedSite } from './lib/envoi/policy.mjs';
import { loadSources, sourcesSummary } from './lib/envoi/sources.mjs';
import { loadInput } from './select-for-prep.mjs';

const FAIL_CODES = ['verrou', 'refus_session', 'quota', 'delai'];
const PROOF_ID = /^[A-Za-z0-9_-]{8,128}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const USAGE = 'Usage: node extensions/agents/envoi.mjs start | inspect --num N --out DIR | reveal --num N --out DIR | sources --num N | fail --num N --code CODE | expire [--now ISO] | list [--state ÉTAT] | proof --num N --upload FILE';
const FLAGS = {
  start: [], inspect: ['num', 'out'], reveal: ['num', 'out'], sources: ['num'], fail: ['num', 'code'], expire: ['now'], list: ['state'], proof: ['num', 'upload'],
};

const usage = (why) => ({ code: 1, out: { error: why ? `${USAGE} (${why})` : USAGE } });
const refuse = (message) => ({ code: 3, out: { error: message } });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, cmd)) return null;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const m = /^--([a-z]+)$/.exec(rest[i]);
    if (!m || !FLAGS[cmd].includes(m[1]) || Object.hasOwn(opts, m[1]) || i + 1 >= rest.length || rest[i + 1].startsWith('--')) return null;
    opts[m[1]] = rest[i + 1];
  }
  for (const f of ['num', 'out', 'code', 'upload']) if (FLAGS[cmd].includes(f) && !Object.hasOwn(opts, f)) return null;
  if (opts.num !== undefined) {
    if (!/^[1-9]\d{0,8}$/.test(opts.num)) return null;
    opts.num = Number(opts.num);
  }
  if (opts.code !== undefined && !FAIL_CODES.includes(opts.code)) return null;
  if (opts.state !== undefined && !ENVOI_STATES.includes(opts.state)) return null;
  if (opts.now !== undefined && !(ISO.test(opts.now) && !Number.isNaN(Date.parse(opts.now)))) return null;
  return { cmd, ...opts };
}

// The entry of dossier `num` that is in one of `states`: its most recent one, or null.
const current = (doc, num, states) => {
  const it = latestFor(doc, num);
  return it && states.includes(it.state) ? it : null;
};

// Keeps an entry running and notes the host its form sends to.
function noteHost(item, form_host) {
  const next = normalizeEnvoi({ ...item, form_host: form_host ?? null });
  if (next) Object.assign(item, next);
}

function offerOf(root, num, item) {
  let row = null;
  try { row = loadInput(root).rows.find((r) => r.num === num) ?? null; } catch { row = null; }
  return { url: row?.url ?? item.url, company: row?.company ?? '', role: row?.role ?? '' };
}

function cvPath(root, num) {
  try {
    const v = loadSources(root, num).values.cv;
    return v && v.kind === 'fichier' ? v.value : null;
  } catch { return null; }
}

async function describe(root, doc, item, { mode, out, inspect, now, prealable = null }) {
  const offer = offerOf(root, item.num, item);
  const at = now().toISOString();
  let res;
  const excluded = excludedSite(offer.url);
  if (excluded) {
    res = { verdict: 'a_la_main', code: excluded.code, label: null, ats: null, form_host: null, fields: [], signature: null, prealable: null, screenshot: null };
  } else {
    const files = mode === 'reveal' ? { cv: cvPath(root, item.num) } : {};
    try {
      res = await inspect({ url: offer.url, company: offer.company, role: offer.role, outDir: out, mode, prealable, files });
    } catch {
      res = { verdict: 'a_la_main', code: 'erreur_interne', label: null, ats: null, form_host: null, fields: [], signature: null, prealable: null, screenshot: null };
    }
  }
  mkdirSync(out, { recursive: true });
  const file = join(out, 'inspection.json');
  writeFileSync(file, `${JSON.stringify(res, null, 2)}\n`);
  let raison = null;
  if (res.verdict === 'a_la_main') {
    setEnvoi(doc, item.request_id, { state: 'a_la_main', code: res.code, label: res.label ?? null, form_host: res.form_host ?? null, at });
    raison = item.raison;
  } else {
    noteHost(item, res.form_host);
  }
  writeEnvois(root, doc);
  return {
    num: item.num, verdict: res.verdict, code: res.code ?? null, raison, ats: res.ats ?? null, form_host: res.form_host ?? null,
    fields: res.fields ?? [], signature: res.signature ?? null, prealable: res.prealable ?? null, inspection: file, screenshot: res.screenshot ?? null,
  };
}

/** Runs one command. Returns {code, out}; `inspect` is replaced by a double in the tests. */
async function run(argv, { inspect = inspectOffer, now = () => new Date(), root = getCareerOpsRoot() } = {}) {
  const a = parseArgs(argv);
  if (!a) return usage();
  let doc;
  try { doc = readEnvoisForWrite(root); } catch { return usage('envois.json illisible'); }

  switch (a.cmd) {
    case 'start': {
      const next = doc.items.filter((x) => x.state === 'demande').sort((x, y) => Date.parse(x.asked_at) - Date.parse(y.asked_at))[0];
      if (!next) return { code: 0, out: { num: null } };
      setEnvoi(doc, next.request_id, { state: 'en_cours', at: now().toISOString() });
      writeEnvois(root, doc);
      return { code: 0, out: { num: next.num, request_id: next.request_id } };
    }
    case 'inspect': {
      const item = current(doc, a.num, ['en_cours']);
      if (!item) return refuse(`le dossier ${a.num} n'a pas d'envoi en cours`);
      return { code: 0, out: await describe(root, doc, item, { mode: 'inspect', out: a.out, inspect, now }) };
    }
    case 'reveal': {
      const item = current(doc, a.num, ['en_cours']);
      if (!item) return refuse(`le dossier ${a.num} n'a pas d'envoi en cours`);
      let last;
      try { last = JSON.parse(readFileSync(join(a.out, 'inspection.json'), 'utf8')); } catch { last = null; }
      if (!isObj(last) || last.verdict !== 'etape_prealable' || !isObj(last.prealable)) return refuse("la dernière inspection ne demande pas d'étape préalable");
      return { code: 0, out: await describe(root, doc, item, { mode: 'reveal', out: a.out, inspect, now, prealable: { kind: last.prealable.kind, label: last.prealable.label ?? null } }) };
    }
    case 'sources': {
      let sources;
      try { sources = loadSources(root, a.num); } catch { return refuse('sources illisibles'); }
      return { code: 0, out: { num: a.num, sources: sourcesSummary(sources) } };
    }
    case 'fail': {
      const item = current(doc, a.num, ['demande', 'en_cours']);
      if (!item) return refuse(`le dossier ${a.num} n'a pas d'envoi en attente`);
      setEnvoi(doc, item.request_id, { state: 'a_la_main', code: a.code, at: now().toISOString() });
      writeEnvois(root, doc);
      return { code: 0, out: { num: a.num, state: 'a_la_main', code: a.code } };
    }
    case 'expire': {
      const t = a.now ? new Date(a.now) : now();
      const expired = [];
      for (const it of doc.items) {
        if (it.state !== 'demande' || t.getTime() - Date.parse(it.asked_at) <= TTL_HOURS * 3600_000) continue;
        setEnvoi(doc, it.request_id, { state: 'a_la_main', code: 'trop_ancienne', at: t.toISOString() });
        expired.push(it.num);
      }
      if (expired.length) writeEnvois(root, doc);
      return { code: 0, out: { expired } };
    }
    case 'list': {
      const items = [...new Set(doc.items.map((x) => x.num))].sort((x, y) => x - y).map((n) => latestFor(doc, n));
      return { code: 0, out: { items: a.state ? items.filter((x) => x.state === a.state) : items } };
    }
    case 'proof': {
      const item = latestFor(doc, a.num);
      if (!item) return refuse(`le dossier ${a.num} n'a pas d'envoi`);
      let up;
      try { up = JSON.parse(readFileSync(a.upload, 'utf8')); } catch { return refuse('fichier de preuve illisible'); }
      const assets = isObj(up) ? up.assets : null;
      if (!Array.isArray(assets) || assets.length !== 2 || !assets.every((x) => isObj(x) && typeof x.opaque_id === 'string' && PROOF_ID.test(x.opaque_id) && x.content_type === 'image/png')) {
        return refuse('la preuve demande exactement deux images png avec un identifiant valide');
      }
      setProof(doc, item.request_id, { before: assets[0].opaque_id, after: assets[1].opaque_id });
      writeEnvois(root, doc);
      return { code: 0, out: { num: a.num, proof: { before: assets[0].opaque_id, after: assets[1].opaque_id } } };
    }
    default: return usage();
  }
}

export async function main(argv, opts = {}) {
  try { return await run(argv, opts); } catch (e) {
    return e?.code === 'TRANSITION' ? refuse('transition non permise') : { code: 1, out: { error: 'erreur interne' } };
  }
}

if (isMainModule(import.meta.url)) {
  const r = await main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(r.out, null, 2)}\n`);
  process.exit(r.code);
}
