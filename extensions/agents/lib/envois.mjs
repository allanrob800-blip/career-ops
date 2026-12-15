// data/envois.json: { schema: 1, items: [{ num, request_id, asked_at, state, code, raison, url, form_host, at, essai, proof }] },
// the send queue of the "Postuler" button. One item per attempt to send a dossier; a dossier has 3 attempts at most.
// Written by the dashboard requests (apply-requests) and by the sender (envoi.mjs); read by the snapshot. Like corrections.mjs,
// the registry never loses an entry: a damaged file is refused, never rewritten, and every write goes through a temporary file.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { REQUEST_ID } from './depannage-queue.mjs';

const SCHEMA = 1;
export const ENVOI_STATES = ['demande', 'en_cours', 'envoyee', 'a_la_main', 'incertain'];
export const TRANSITIONS = {
  demande: ['en_cours', 'a_la_main'],
  en_cours: ['envoyee', 'a_la_main', 'incertain'],
  incertain: ['envoyee', 'a_la_main'],
  envoyee: [],
  a_la_main: [],
};
export const MAX_ESSAIS = 3;
export const TTL_HOURS = 24;
export const MAX_LABEL = 120;
const MAX_TEXT = 300;
const MAX_URL = 2000;

/** The reason of a hand-over, by key. `{libellé}` is replaced by the label of the field. `reessai`: a new attempt is allowed. */
export const RAISONS = {
  site_compte: { texte: 'ce site demande un compte', reessai: false },
  site_robots: { texte: 'ce site refuse les envois automatiques', reessai: false },
  compte: { texte: 'ce site demande un compte', reessai: false },
  captcha: { texte: 'ce site refuse les envois automatiques', reessai: false },
  bloque: { texte: 'ce site refuse les envois automatiques', reessai: false },
  ferme: { texte: 'offre fermée', reessai: false },
  autre_offre: { texte: "la page n'est pas celle de l'offre", reessai: false },
  illisible: { texte: 'formulaire illisible', reessai: false },
  etape_inconnue: { texte: 'étape préalable non prise en charge', reessai: false },
  case_interdite: { texte: 'case obligatoire non permise : {libellé}', reessai: false },
  hote_non_permis: { texte: 'le formulaire envoie vers un site non permis', reessai: false },
  refus_session: { texte: "la session d'envoi a refusé d'envoyer", reessai: false },
  non_recu: { texte: "pas d'e-mail de confirmation reçu", reessai: false },
  question: { texte: 'question sans réponse sûre : {libellé}', reessai: true },
  lettre: { texte: 'lettre demandée : écris ton pourquoi', reessai: true },
  formulaire_change: { texte: 'le formulaire a changé, réessaie', reessai: true },
  injoignable: { texte: 'page injoignable', reessai: true },
  delai: { texte: 'délai dépassé', reessai: true },
  verrou: { texte: 'verrou tenu trop longtemps', reessai: true },
  trop_ancienne: { texte: 'demande trop ancienne', reessai: true },
  quota: { texte: 'limite de 5 envois par jour atteinte', reessai: true },
  erreur_interne: { texte: "erreur interne de l'envoi", reessai: true },
};

// A time must say its zone (Z or an offset): a zone-less time would shift the Paris-day filter of the snapshot.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const PROOF = /^[A-Za-z0-9_-]{8,128}$/;
const CODE = /^[a-z][a-z_]{0,39}$/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isTime = (s) => typeof s === 'string' && ISO.test(s) && !Number.isNaN(Date.parse(s));
const textOrNull = (v, max) => v === null || (typeof v === 'string' && v.length >= 1 && v.length <= max && !CONTROL.test(v));
const proofOrNull = (v) => v === null || (typeof v === 'string' && PROOF.test(v));

export const envoisPath = (root) => join(root, 'data', 'envois.json');

/** The normalized item, or null when `v` is not a valid entry of the queue. */
export function normalizeEnvoi(v) {
  if (!isObj(v)) return null;
  if (!Number.isInteger(v.num) || v.num <= 0) return null;
  if (typeof v.request_id !== 'string' || !REQUEST_ID.test(v.request_id)) return null;
  if (!isTime(v.asked_at) || !isTime(v.at)) return null;
  if (!ENVOI_STATES.includes(v.state)) return null;
  if (!(v.code === null || (typeof v.code === 'string' && CODE.test(v.code)))) return null;
  if (!textOrNull(v.raison, MAX_TEXT) || !textOrNull(v.form_host, 253)) return null;
  if (typeof v.url !== 'string' || v.url.length < 1 || v.url.length > MAX_URL || CONTROL.test(v.url)) return null;
  if (!Number.isInteger(v.essai) || v.essai < 1 || v.essai > MAX_ESSAIS) return null;
  if (!isObj(v.proof) || !proofOrNull(v.proof.before) || !proofOrNull(v.proof.after)) return null;
  return {
    num: v.num, request_id: v.request_id, asked_at: v.asked_at, state: v.state, code: v.code, raison: v.raison, url: v.url,
    form_host: v.form_host, at: v.at, essai: v.essai, proof: { before: v.proof.before, after: v.proof.after },
  };
}

function parse(raw) {
  const doc = JSON.parse(raw);
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items)) throw new Error(`envois.json must be {schema: ${SCHEMA}, items: []}`);
  return doc;
}

function readRaw(root) {
  try { return readFileSync(envoisPath(root), 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
}

/** The queue in {root}/data/envois.json. Absent: empty. Unreadable (invalid JSON, another shape): throws. A malformed item is dropped. */
export function readEnvois(root) {
  const raw = readRaw(root);
  if (raw === null) return { schema: SCHEMA, items: [] };
  return { schema: SCHEMA, items: parse(raw).items.map(normalizeEnvoi).filter(Boolean) };
}

/** The queue for a change: throws, naming the indexes (and request ids) of the items readEnvois would drop, so a write never erases an entry. */
export function readEnvoisForWrite(root) {
  const raw = readRaw(root);
  if (raw === null) return { schema: SCHEMA, items: [] };
  const doc = parse(raw);
  const bad = doc.items.map((it, i) => (normalizeEnvoi(it) ? null : `#${i}${isObj(it) && typeof it.request_id === 'string' ? ` (${it.request_id.slice(0, 40)})` : ''}`)).filter(Boolean);
  if (bad.length) throw new Error(`invalid items would be lost: ${bad.join(', ')}`);
  return doc;
}

/** Writes the queue atomically: a temporary file beside it, then a rename over it. Throws on another shape. */
export function writeEnvois(root, doc) {
  if (!isObj(doc) || doc.schema !== SCHEMA || !Array.isArray(doc.items)) throw new Error(`envois must be {schema: ${SCHEMA}, items: []}`);
  const file = envoisPath(root);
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

const itemsOf = (doc, num) => doc.items.filter((x) => x.num === num);

/** The most recent item (by asked_at, the later one in the file on a tie) of dossier `num`, or null. */
export function latestFor(doc, num) {
  let best = null;
  for (const it of itemsOf(doc, num)) if (best === null || Date.parse(it.asked_at) >= Date.parse(best.asked_at)) best = it;
  return best;
}

/** Why a new request for dossier `num` is refused, or null when it may be added. */
export function refusalFor(doc, num) {
  const items = itemsOf(doc, num);
  if (!items.length) return null;
  const last = latestFor(doc, num);
  if (['demande', 'en_cours', 'incertain'].includes(last.state)) return 'envoi déjà demandé';
  if (items.some((x) => x.state === 'envoyee')) return 'déjà envoyée';
  if (items.length >= MAX_ESSAIS) return "plus d'essai possible";
  if (last.state === 'a_la_main' && !(last.code && RAISONS[last.code]?.reessai === true)) return `à envoyer toi-même : ${last.raison ?? 'raison inconnue'}`;
  return null;
}

/** Adds a `demande` (doc changed in place): 'added', or 'duplicate' for a known request_id. Throws code REFUSED (message: the reason). */
export function addEnvoi(doc, { num, request_id, asked_at, url }) {
  if (doc.items.some((x) => x.request_id === request_id)) return 'duplicate';
  const why = refusalFor(doc, num);
  if (why) throw Object.assign(new Error(why), { code: 'REFUSED' });
  const item = normalizeEnvoi({
    num, request_id, asked_at, state: 'demande', code: null, raison: null, url, form_host: null, at: asked_at,
    essai: itemsOf(doc, num).length + 1, proof: { before: null, after: null },
  });
  if (!item) throw new Error('invalid envoi');
  doc.items.push(item);
  return 'added';
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);

/** Moves item `request_id` to `state` (TRANSITIONS only: code TRANSITION). `code` gives `raison` from RAISONS, `{libellé}` taking `label`. */
export function setEnvoi(doc, request_id, { state, code = null, label = null, form_host, at } = {}) {
  const item = doc.items.find((x) => x.request_id === request_id);
  if (!item) throw new Error(`no envoi ${request_id}`);
  if (!ENVOI_STATES.includes(state)) throw new Error(`unknown state ${state}`);
  if (!TRANSITIONS[item.state].includes(state)) throw Object.assign(new Error(`${item.state} -> ${state} is not allowed`), { code: 'TRANSITION' });
  if (code !== null && !Object.hasOwn(RAISONS, code)) throw new Error(`unknown code ${code}`);
  const next = normalizeEnvoi({
    ...item, state, code, at: at ?? item.at, form_host: form_host === undefined ? item.form_host : form_host,
    raison: code === null ? null : RAISONS[code].texte.replace('{libellé}', oneLine(label)),
  });
  if (!next) throw new Error('invalid envoi change');
  Object.assign(item, next);
  return doc;
}

/** Records the proof ids (before / after the click) on item `request_id`; a key left undefined is kept. */
export function setProof(doc, request_id, { before, after } = {}) {
  const item = doc.items.find((x) => x.request_id === request_id);
  if (!item) throw new Error(`no envoi ${request_id}`);
  const next = normalizeEnvoi({ ...item, proof: { before: before === undefined ? item.proof.before : before, after: after === undefined ? item.proof.after : after } });
  if (!next) throw new Error('invalid proof');
  Object.assign(item, next);
  return doc;
}

/** Items waiting or running (`demande` and `en_cours`). */
export const openCount = (doc) => doc.items.filter((x) => x.state === 'demande' || x.state === 'en_cours').length;
