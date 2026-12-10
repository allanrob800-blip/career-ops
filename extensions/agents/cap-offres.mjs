#!/usr/bin/env node
// Writes the per-row registry data/cap-offres.json. Output: {"ok": true} or {"ok": false, "error": "…"} and exit 1.
// A data/cap-offres.json that exists but is not a valid registry is refused (exit 1) and left untouched.
//   set-tri --num N --famille <nom|autre> [--metier T] [--commune C] --terrain oui|non|inconnu
//   doublon --num N --of M
//   verifiee --num N [--at ISO]
//   garder --num N [--at ISO]      the candidate's choice (an offer they asked to analyse): par_candidat = {verdict: 'garde', at}
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { readCapOffresForWrite, writeCapOffres, itemOf, cleanText, isoOrNull, MAX_TEXT } from './lib/cap-offres.mjs';

const FLAGS = { 'set-tri': ['num', 'famille', 'metier', 'commune', 'terrain'], doublon: ['num', 'of'], verifiee: ['num', 'at'], garder: ['num', 'at'] };
const TERRAIN = ['oui', 'non', 'inconnu'];

function parseFlags(cmd, args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const name = args[i].startsWith('--') ? args[i].slice(2) : null;
    if (!name || !FLAGS[cmd].includes(name) || i + 1 >= args.length || name in out) throw new Error(`bad argument: ${args[i]}`);
    out[name] = args[++i];
  }
  return out;
}
function posInt(v, name) {
  if (typeof v !== 'string' || !/^[1-9]\d*$/.test(v)) throw new Error(`--${name} must be an integer > 0`);
  return Number(v);
}
function optText(v, name) {
  if (v === undefined) return null;
  const s = cleanText(v, MAX_TEXT);
  if (s === null) throw new Error(`--${name} must be 1 to ${MAX_TEXT} characters`);
  return s;
}

export function runCommand(root, cmd, args) {
  if (!FLAGS[cmd]) throw new Error('usage: set-tri|doublon|verifiee|garder (see header of cap-offres.mjs)');
  const f = parseFlags(cmd, args);
  const num = posInt(f.num, 'num');
  const reg = readCapOffresForWrite(root);
  const item = itemOf(reg, num);
  if (cmd === 'set-tri') {
    const famille = cleanText(f.famille, MAX_TEXT);
    if (famille === null) throw new Error('--famille is required (a family name or "autre")');
    if (!TERRAIN.includes(f.terrain)) throw new Error('--terrain must be oui, non or inconnu');
    Object.assign(item.tri, { famille, metier: optText(f.metier, 'metier'), commune: optText(f.commune, 'commune'), terrain_region: f.terrain, verdict: null, raison: null, at: null });
  } else if (cmd === 'doublon') {
    const of = posInt(f.of, 'of');
    if (of === num) throw new Error('--num and --of must differ');
    item.doublon_de = of;
  } else {
    let at = new Date().toISOString();
    if (f.at !== undefined) {
      at = isoOrNull(f.at);
      if (at === null) throw new Error('--at must be an ISO date');
    }
    if (cmd === 'garder') item.tri.par_candidat = { verdict: 'garde', at };
    else item.verifiee_at = at;
  }
  writeCapOffres(root, reg);
}

if (isMainModule(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    runCommand(getCareerOpsRoot(), cmd, rest);
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: e.message })}\n`);
    process.exit(1);
  }
}
