// The closed list of sources that may fill a field of an application form (spec « Association »). A value typed into
// a form comes from one of these and from nowhere else: the dossier of the row, the profile, the form kit, the offer
// registry. Nothing is invented, nothing is free text. The mapping file (mapping.mjs) only names a source.
//   loadSources(root, num) -> Sources = {num, values: {[source]: {kind: 'texte'|'fichier'|'case', value}}, letterReady}
// A source with no value is absent from `values`. Pure apart from reading files of the data root.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { buildKit } from '../../../dashboard/lib/snapshot.mjs';
import { readDossiers } from '../dossiers.mjs';
import { readCapOffres } from '../cap-offres.mjs';

export const KIT_SOURCE_KEYS = ['notice', 'salary_digits', 'salary_sentence', 'mobility', 'driving_licence', 'years_experience', 'agent_public'];

// buildKit key -> source name.
const IDENTITE = {
  first_name: 'identite.prenom', last_name: 'identite.nom', email: 'identite.email', phone: 'identite.telephone',
  city: 'identite.ville', linkedin: 'identite.linkedin', civilite: 'identite.civilite',
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function readOrEmpty(file) {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

// The absolute path of `rel` when it names a regular file inside the data root (symbolic links resolved), else null.
function fileInRoot(root, rel) {
  if (typeof rel !== 'string' || rel.trim() === '' || isAbsolute(rel)) return null;
  try {
    const base = realpathSync(root);
    const real = realpathSync(resolve(root, rel));
    const inside = relative(base, real);
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return null;
    if (!statSync(real).isFile()) return null;
    return join(base, inside);
  } catch { return null; }
}

/** The sources of the application for tracker row `num` (see the header). */
export function loadSources(root, num) {
  const values = {};
  const put = (source, kind, value) => { if (value !== null && value !== undefined) values[source] = { kind, value }; };

  let kit = [];
  try { kit = buildKit(readOrEmpty(join(root, 'config', 'profile.yml')), readOrEmpty(join(root, 'data', 'form-kit.json')) || null); } catch { kit = []; }
  const byKey = new Map();
  for (const e of kit) if (!byKey.has(e.key)) byKey.set(e.key, e.value);
  for (const [key, source] of Object.entries(IDENTITE)) put(source, 'texte', byKey.get(key) ?? null);
  for (const key of KIT_SOURCE_KEYS) put(`kit.${key}`, 'texte', byKey.get(key) ?? null);

  let d = null;
  try {
    const store = readDossiers(root);
    const found = store.dossiers[String(num)];
    d = isObj(found) ? found : null;
  } catch { d = null; }
  if (d) {
    // The CV is the dossier's own PDF; the letter only when it is ready.
    put('cv', 'fichier', fileInRoot(root, isObj(d.cv) ? d.cv.pdf : null));
    if (isObj(d.letter) && d.letter.state === 'prete') {
      put('lettre', 'fichier', fileInRoot(root, d.letter.pdf));
      put('lettre.texte', 'texte', text(d.letter.text));
    }
    put('message', 'texte', text(d.message));
    if (Array.isArray(d.answers)) d.answers.forEach((x, i) => put(`reponse.${i}`, 'texte', isObj(x) ? text(x.a) : null));
    put('source', 'texte', text(d.source_choice));
  }

  const item = readCapOffres(root).items[String(num)];
  put('offre.lieu', 'texte', item && isObj(item.tri) ? text(item.tri.commune) : null);

  // Always there: the one consent that is allowed (recruitment only, decided by the mapping check), and « leave empty ».
  values.consentement = { kind: 'case', value: true };
  values.vide = { kind: 'texte', value: '' };
  return { num, values, letterReady: Boolean(values.lettre || values['lettre.texte']) };
}

// ---- choices ----

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Equality after lower case, accents removed, punctuation and spaces folded. Two empty texts are not equal. */
export function sameChoice(a, b) {
  const n = (s) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim();
  const x = n(a);
  return x !== '' && x === n(b);
}

// The numbers of a salary option, in euros: spaces, no-break spaces, « € » and thousands dots removed; k is x1000.
function salaryNumbers(option) {
  let t = fold(option).replace(/€|eur(os?)?\b/g, ' ');
  t = t.replace(/(?<=\d)[\s  ]+(?=\d{3}(?!\d))/g, '').replace(/(?<=\d)\.(?=\d{3}(?!\d))/g, '');
  const found = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*(k)?/g)].map((m) => ({ n: parseFloat(m[1].replace(',', '.')), k: Boolean(m[2]) }));
  const anyK = found.some((x) => x.k);
  return found.map((x) => (x.k || (anyK && x.n < 1000) ? x.n * 1000 : x.n));
}

// {lo, hi} (inclusive) read from a salary option, or null when it does not read with certainty.
function salaryRange(option) {
  const t = fold(option);
  const nums = salaryNumbers(option);
  if (nums.length === 0 || nums.length > 2) return null;
  if (nums.length === 2) return { lo: Math.min(...nums), hi: Math.max(...nums) };
  const [x] = nums;
  if (/inferieur|moins de|jusqu|maximum|au plus|^\s*</.test(t)) return { lo: -Infinity, hi: x };
  if (/superieur|plus de|a partir|au moins|minimum|^\s*>|\+/.test(t)) return { lo: x, hi: Infinity };
  return { lo: x, hi: x };
}

/** The option of `options` whose range holds `digits`, only when exactly one does (a border value gives null). */
export function salaryOption(options, digits) {
  if (!Array.isArray(options)) return null;
  const s = String(digits ?? '').replace(/[\s  ]/g, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  const hits = options.filter((o) => { const r = salaryRange(o); return r && n >= r.lo && n <= r.hi; });
  return hits.length === 1 ? hits[0] : null;
}

// A duration in days read from text: « immédiate » 0, « N jours », « N semaines » (7N), « N mois » (30N); else null.
function noticeDays(raw) {
  const t = fold(raw);
  const m = t.match(/(\d+)\s*(jours?|j\b|semaines?|sem\b|mois)/);
  if (m) return Number(m[1]) * (/^(jour|j)/.test(m[2]) ? 1 : /^sem/.test(m[2]) ? 7 : 30);
  if (/immediat|disponible/.test(t)) return 0;
  return null;
}
const openEnded = (raw) => /^\s*(\+|>|plus de|au[- ]dela)/.test(fold(raw));
const noticeNorm = (raw) => fold(raw).replace(/\+\s*/g, 'plus ').replace(/[^a-z0-9]+/g, ' ').trim();

/** The option of `options` that says the same notice period as `notice`, only when exactly one does. */
export function noticeOption(options, notice) {
  if (!Array.isArray(options) || noticeNorm(notice) === '') return null;
  const days = noticeDays(notice);
  const open = openEnded(notice);
  const hits = options.filter((o) => {
    if (openEnded(o)) {
      const limit = noticeDays(o);
      if (open) return noticeNorm(o) === noticeNorm(notice);
      return limit !== null && days !== null && days > limit;
    }
    if (noticeNorm(o) !== '' && noticeNorm(o) === noticeNorm(notice)) return true;
    const d = noticeDays(o);
    return !open && d !== null && days !== null && d === days;
  });
  return hits.length === 1 ? hits[0] : null;
}

// What the page may show of a source: the value for the facts that are not personal contact data, else nothing.
const SHOWN = (source) => source.startsWith('kit.') || source === 'identite.civilite' || source === 'offre.lieu' || source === 'source';

/** [{source, kind, apercu}] for the page and the session: no e-mail, no phone and no dossier text on screen. */
export function sourcesSummary(sources) {
  return Object.entries(sources?.values || {}).map(([source, v]) => ({
    source, kind: v.kind, apercu: SHOWN(source) && typeof v.value === 'string' ? v.value : null,
  }));
}
