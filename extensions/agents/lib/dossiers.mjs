// The per-application dossier store, {DATA_ROOT}/data/dossiers.json:
//   { schema: 1, dossiers: { "<tracker num>": Dossier } }
// See extensions/docs/plans/2026-11-27-agents.md, "Contrats de fichiers", for the Dossier shape.
// setWhy, addRetouche, setValidated and clearValidated change the store in memory; only writeDossiers touches the disk.
// validated_at (optional, ISO or null): the candidate validated this ready dossier for sending (« Valider pour envoi »).
// A dossier sent back to a_refaire (addRetouche), prepared again or given its letter (the Expert writes
// validated_at: null) loses it.
// origin (optional, 'routine' | 'cap-session'; absent means routine): who prepared it. The routine's daily cap ignores cap-session dossiers.
// contact (optional, object or null): the person to write to at the company, never invented:
//   { name, title, profile_url, search_url, source_url, found_at, note, message, contacted_at }
//   name, title, profile_url, source_url, found_at, contacted_at: string or null (the last two ISO); search_url, note,
//   message: strings. profile_url is a LinkedIn /in/<slug> URL, search_url a LinkedIn people search with `keywords`
//   (https, host www.linkedin.com, linkedin.com or fr.linkedin.com). Length bounds are applied at export, not here.
// validateDossier does not look at contact: an invalid one never makes a dossier invalid (the export drops it).
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';

const SCHEMA = 1;
const TEXT_MAX = 500;
const MESSAGE_MAX = 1200;
const STATES = new Set(['pret', 'a_verifier', 'a_refaire']);
const LETTER_STATES = new Set(['a_completer', 'prete']);
const NO_DOSSIER = 'no dossier for this application';
const NOT_READY = 'dossier not ready';
const CHANGED = 'dossier changed since you looked at it';
const LINKEDIN_HOSTS = new Set(['www.linkedin.com', 'linkedin.com', 'fr.linkedin.com']);
const NO_CONTACT = 'no contact for this dossier';
const CONTROL = /\p{Cc}/u;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIso = (v) => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));
const isText = (v) => typeof v === 'string' && v.trim() !== '';
// A data-root-relative path: no absolute path, no `..` segment.
const isRelPath = (v) => isText(v) && !isAbsolute(v) && !v.split(/[\\/]/).includes('..');
const chars = (s) => [...s].length;

const dossiersPath = (root) => join(root, 'data', 'dossiers.json');

function shapeError(store) {
  if (!isObj(store) || store.schema !== SCHEMA || !isObj(store.dossiers)) return `dossiers store must be {schema: ${SCHEMA}, dossiers: {}}`;
  return null;
}

/** The store in {root}/data/dossiers.json. Absent file: an empty store. Invalid JSON or another shape: throws. */
export function readDossiers(root) {
  let text;
  try { text = readFileSync(dossiersPath(root), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { schema: SCHEMA, dossiers: {} };
    throw e;
  }
  const store = JSON.parse(text);
  const err = shapeError(store);
  if (err) throw new Error(err);
  return store;
}

/** Writes the store atomically: a temporary file beside it, then a rename over it. */
export function writeDossiers(root, store) {
  const err = shapeError(store);
  if (err) throw new Error(err);
  const file = dossiersPath(root);
  mkdirSync(join(root, 'data'), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Text typed on the page (`why`, `retouche`): whitespace runs (line breaks included) become one space, edges are
 * trimmed. null when the result is empty, longer than 500 characters, or still holds a control character.
 */
export function normalizeText(raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/\s+/g, ' ').trim();
  if (!t || chars(t) > TEXT_MAX || CONTROL.test(t)) return null;
  return t;
}

/** null when `d` matches the Dossier contract, else the first problem found. */
export function validateDossier(d) {
  if (!isObj(d)) return 'dossier must be an object';
  if (!STATES.has(d.state)) return 'state must be pret, a_verifier or a_refaire';
  if (!isIso(d.prepared_at)) return 'prepared_at must be an ISO date';
  if (!Number.isInteger(d.report_num) || d.report_num < 1) return 'report_num must be a positive integer';
  if (!isObj(d.cv) || !isRelPath(d.cv.pdf) || !isRelPath(d.cv.html)) return 'cv must be {pdf, html} relative paths';
  const l = d.letter;
  if (!isObj(l) || !LETTER_STATES.has(l.state)) return 'letter.state must be a_completer or prete';
  if (l.why !== null && typeof l.why !== 'string') return 'letter.why must be a string or null';
  if (l.why_at !== null && !isIso(l.why_at)) return 'letter.why_at must be an ISO date or null';
  if (l.pdf !== null && !isRelPath(l.pdf)) return 'letter.pdf must be a relative path or null';
  if (l.why_by !== undefined && l.why_by !== 'claude' && l.why_by !== 'candidat') return 'letter.why_by must be claude or candidat when present';
  if (typeof d.message !== 'string' || chars(d.message) > MESSAGE_MAX) return `message must be a string of at most ${MESSAGE_MAX} characters`;
  if (!Array.isArray(d.answers) || !d.answers.every((x) => isObj(x) && isText(x.q) && typeof x.a === 'string')) return 'answers must be [{q, a}]';
  if (!isRelPath(d.strategy)) return 'strategy must be a relative path';
  if (!isObj(d.check) || typeof d.check.ok !== 'boolean' || !Array.isArray(d.check.reasons)
    || !d.check.reasons.every((r) => typeof r === 'string')) return 'check must be {ok: boolean, reasons: [string]}';
  if (!Array.isArray(d.retouches) || !d.retouches.every((r) => isObj(r) && isText(r.text) && isIso(r.at)
    && (r.done_at === null || isIso(r.done_at)))) return 'retouches must be [{text, at, done_at}]';
  if (d.validated_at !== undefined && d.validated_at !== null && !isIso(d.validated_at)) return 'validated_at must be an ISO date or null';
  if (d.origin !== undefined && d.origin !== 'routine' && d.origin !== 'cap-session') return 'origin must be routine or cap-session when present';
  return null;
}

// The dossier stored under tracker number `num`, or null.
function dossierFor(store, num) {
  const n = typeof num === 'number' ? num : /^\d+$/.test(String(num ?? '')) ? parseInt(num, 10) : NaN;
  if (!Number.isInteger(n) || !isObj(store) || !isObj(store.dossiers)) return null;
  const d = store.dossiers[String(n)];
  return isObj(d) ? d : null;
}

// Shared checks of setWhy / addRetouche: {d, text} or {error}.
function prepare(store, num, raw, at) {
  const d = dossierFor(store, num);
  if (!d) return { error: NO_DOSSIER };
  const text = normalizeText(raw);
  if (text === null) return { error: `text must be 1 to ${TEXT_MAX} characters with no control character` };
  if (!isIso(at)) return { error: 'at must be an ISO date' };
  return { d, text };
}

/**
 * The candidate's answer to « Pourquoi cette entreprise ? »: sets letter.why, letter.why_at and letter.why_by
 * (`candidat`, replacing an answer Claude drafted). A letter already written from the previous answer goes back to
 * `a_completer` so the Expert rewrites it, and the validation is dropped: the candidate validates the new letter. The
 * old PDF path stays until the new letter replaces it. The dossier state does not change.
 */
export function setWhy(store, num, text, at) {
  const p = prepare(store, num, text, at);
  if (p.error) return { ok: false, reason: p.error };
  if (!isObj(p.d.letter)) p.d.letter = { state: 'a_completer', why: null, why_at: null, pdf: null };
  p.d.letter.why = p.text;
  p.d.letter.why_at = at;
  p.d.letter.why_by = 'candidat';
  if (p.d.letter.state === 'prete') {
    p.d.letter.state = 'a_completer';
    p.d.validated_at = null;
  }
  return { ok: true };
}

/** A retouche request: appends {text, at, done_at: null} and sends the dossier back to a_refaire. */
export function addRetouche(store, num, text, at) {
  const p = prepare(store, num, text, at);
  if (p.error) return { ok: false, reason: p.error };
  if (!Array.isArray(p.d.retouches)) p.d.retouches = [];
  p.d.retouches.push({ text: p.text, at, done_at: null });
  p.d.state = 'a_refaire';
  p.d.validated_at = null;
  return { ok: true };
}

/**
 * « Valider pour envoi »: sets validated_at, only on a dossier in state pret whose prepared_at is still `preparedAt`,
 * the version the candidate reviewed (a dossier prepared again since is refused). A dossier already validated keeps
 * its first date (postule takes the validated dossiers oldest validated_at first).
 */
export function setValidated(store, num, at, preparedAt) {
  const d = dossierFor(store, num);
  if (!d) return { ok: false, reason: NO_DOSSIER };
  if (!isIso(at)) return { ok: false, reason: 'at must be an ISO date' };
  if (d.state !== 'pret') return { ok: false, reason: NOT_READY };
  if (preparedAt !== d.prepared_at) return { ok: false, reason: CHANGED };
  if (!isIso(d.validated_at)) d.validated_at = at;
  return { ok: true };
}

/** « Annuler la validation »: validated_at becomes null, whatever the state. */
export function clearValidated(store, num) {
  const d = dossierFor(store, num);
  if (!d) return { ok: false, reason: NO_DOSSIER };
  d.validated_at = null;
  return { ok: true };
}

// The parsed https LinkedIn URL on an allowed host, or null.
function linkedInUrl(u) {
  if (typeof u !== 'string' || CONTROL.test(u) || u !== u.trim()) return null;
  let url;
  try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'https:' || !LINKEDIN_HOSTS.has(url.hostname)) return null;
  return url.port === '' && url.username === '' && url.password === '' ? url : null;
}

/** true for https://{www.,fr.,}linkedin.com/in/<slug>, with an optional trailing slash. */
export function isLinkedInProfileUrl(u) {
  const url = linkedInUrl(u);
  return url !== null && /^\/in\/[^/]+\/?$/.test(url.pathname);
}

/** true for a LinkedIn people search: path /search/results/people/ and a non-empty `keywords` parameter. */
export function isLinkedInSearchUrl(u) {
  const url = linkedInUrl(u);
  return url !== null && url.pathname === '/search/results/people/' && (url.searchParams.get('keywords') ?? '') !== '';
}

/** null when `c` matches the contact contract, else the first problem found. */
export function validateContact(c) {
  if (!isObj(c)) return 'contact must be an object';
  for (const k of ['name', 'title']) {
    if (c[k] !== null && (typeof c[k] !== 'string' || CONTROL.test(c[k]))) return `contact.${k} must be a string with no control character, or null`;
  }
  if (c.profile_url !== null && !isLinkedInProfileUrl(c.profile_url)) return 'contact.profile_url must be a LinkedIn profile URL or null';
  if (!isLinkedInSearchUrl(c.search_url)) return 'contact.search_url must be a LinkedIn people search URL';
  if (c.source_url !== null && (typeof c.source_url !== 'string' || CONTROL.test(c.source_url))) return 'contact.source_url must be a string or null';
  for (const k of ['found_at', 'contacted_at']) {
    if (c[k] !== null && !isIso(c[k])) return `contact.${k} must be an ISO date or null`;
  }
  if (typeof c.note !== 'string') return 'contact.note must be a string';
  if (typeof c.message !== 'string') return 'contact.message must be a string';
  return null;
}

/** « J'ai contacté »: sets contact.contacted_at; a contact already marked keeps its first date. */
export function setContacted(store, num, at) {
  const d = dossierFor(store, num);
  if (!d) return { ok: false, reason: NO_DOSSIER };
  if (!isObj(d.contact)) return { ok: false, reason: NO_CONTACT };
  if (!isIso(at)) return { ok: false, reason: 'at must be an ISO date' };
  if (!isIso(d.contact.contacted_at)) d.contact.contacted_at = at;
  return { ok: true };
}

/** Removes the contact (sets it to null). true when there was one to remove. */
export function purgeContact(store, num) {
  const d = dossierFor(store, num);
  if (!d || !isObj(d.contact)) return false;
  d.contact = null;
  return true;
}
