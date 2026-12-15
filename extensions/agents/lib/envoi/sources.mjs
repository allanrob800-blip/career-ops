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

// Comparison signs are words: « < 10 ans » is not « 10 ans », « + 3 mois » is not « 3 mois », « -5 » is not « 5 ».
const signed = (s) => fold(s).replace(/[≤]/g, ' lte ').replace(/[≥]/g, ' gte ').replace(/</g, ' lt ').replace(/>/g, ' gt ')
  .replace(/\+/g, ' plus ').replace(/^\s*[-−–]\s*(?=\d)/, 'minus ');

/** Equality after lower case, accents removed, punctuation and spaces folded; signs < > + and a leading - are kept. Two empty texts are not equal. */
export function sameChoice(a, b) {
  const n = (s) => signed(s).replace(/[^a-z0-9]+/g, ' ').trim();
  const x = n(a);
  return x !== '' && x === n(b);
}

// ---- salary ----

const PERIOD = /mois|mensuel|\/\s*m\b|\bjour|journalier|\/\s*j\b|heure|horaire|\/\s*h\b|semaine|hebdo/;
const MIN_ANNUAL = 10_000;

// The numbers of a salary option, in euros: spaces, no-break spaces, « € » and thousands dots removed; k is x1000;
// in « 30 - 35 000 » the small number is thousands too.
function salaryNumbers(option) {
  let t = fold(option).replace(/€|eur(os?)?\b/g, ' ');
  t = t.replace(/(?<=\d)[\s\u00a0\u202f]+(?=\d{3}(?!\d))/g, '').replace(/(?<=\d)\.(?=\d{3}(?!\d))/g, '');
  const found = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*(k)?/g)].map((m) => ({ n: parseFloat(m[1].replace(',', '.')), k: Boolean(m[2]) }));
  const anyK = found.some((x) => x.k);
  const nums = found.map((x) => (x.k || (anyK && x.n < 1000) ? x.n * 1000 : x.n));
  if (nums.length === 2 && Math.max(...nums) >= 1000 && Math.min(...nums) < 1000) {
    const i = nums[0] < nums[1] ? 0 : 1;
    nums[i] *= 1000;
  }
  return nums;
}

// {lo, hi} (inclusive) read from a salary option, or null when it does not read with certainty.
function salaryRange(option) {
  const t = fold(option);
  const nums = salaryNumbers(option);
  if (nums.length === 0 || nums.length > 2) return null;
  if (nums.length === 2) return { lo: Math.min(...nums), hi: Math.max(...nums) };
  const [x] = nums;
  if (/inferieur|moins de|jusqu|maximum|au plus|^\s*</.test(t)) return { lo: -Infinity, hi: x };
  if (/superieur|plus de|a partir|au moins|minimum|au-dela|au dela|et plus|^\s*>|\+/.test(t)) return { lo: x, hi: Infinity };
  return { lo: x, hi: x };
}

/**
 * The option of `options` whose range holds `digits` (euros a year), only when exactly one does. A border value gives
 * null; so does a list that speaks of months, days or hours, or whose lower bound is under 10 000.
 */
export function salaryOption(options, digits) {
  if (!Array.isArray(options)) return null;
  const s = String(digits ?? '').replace(/[\s\u00a0\u202f]/g, '');
  if (!/^\d+$/.test(s)) return null;
  if (options.some((o) => PERIOD.test(fold(o)))) return null;
  const n = Number(s);
  const ranges = options.map(salaryRange);
  if (ranges.some((r) => r && Number.isFinite(r.lo) && r.lo < MIN_ANNUAL)) return null;
  const hits = options.filter((o, i) => ranges[i] && n >= ranges[i].lo && n <= ranges[i].hi);
  return hits.length === 1 ? hits[0] : null;
}

// ---- notice ----

const UNIT_DAYS = (u) => (/^(jour|j$)/.test(u) ? 1 : /^sem/.test(u) ? 7 : 30);
const DUR = '(jours?|j|semaines?|sem|mois)\\b';
const UPPER = /inferieur|moins de|jusqu|maximum|au plus|^\s*</;
const LOWER_INCL = /et plus|au moins|minimum|a partir de/;
const LOWER = /superieur|plus de|au-dela|au dela|^\s*>|^\s*\+/;

// How a notice option reads: {lo, hi, loOpen, hiOpen} in days (open: the bound itself is not inside), or null.
function noticeRange(raw) {
  const t = fold(raw);
  const span = t.match(new RegExp(`(\\d+)\\s*(?:a|et|-|–)\\s*(\\d+)\\s*${DUR}`));
  if (span) {
    const u = UNIT_DAYS(span[3]);
    return { lo: Number(span[1]) * u, hi: Number(span[2]) * u, loOpen: false, hiOpen: false };
  }
  const one = t.match(new RegExp(`(\\d+)\\s*${DUR}`));
  if (!one) return /immediat|disponible/.test(t) ? { lo: 0, hi: 0, loOpen: false, hiOpen: false } : null;
  const d = Number(one[1]) * UNIT_DAYS(one[2]);
  if (UPPER.test(t)) return { lo: -Infinity, hi: d, loOpen: false, hiOpen: !/jusqu|maximum|au plus/.test(t) };
  if (LOWER_INCL.test(t)) return { lo: d, hi: Infinity, loOpen: false, hiOpen: false };
  if (LOWER.test(t)) return { lo: d, hi: Infinity, loOpen: true, hiOpen: false };
  return { lo: d, hi: d, loOpen: false, hiOpen: false };
}
const plainNotice = (raw) => {
  const r = noticeRange(raw);
  return r && r.lo === r.hi && Number.isFinite(r.lo) ? r.lo : null;
};
const noticeNorm = (raw) => signed(raw).replace(/[^a-z0-9]+/g, ' ').trim();

/** The option of `options` that truly contains the notice period `notice`, only when exactly one does. */
export function noticeOption(options, notice) {
  if (!Array.isArray(options) || noticeNorm(notice) === '') return null;
  const days = plainNotice(notice);
  const hits = options.filter((o) => {
    const r = noticeRange(o);
    if (days === null || !r) return noticeNorm(o) !== '' && noticeNorm(o) === noticeNorm(notice);
    const aboveLo = r.loOpen ? days > r.lo : days >= r.lo;
    const belowHi = r.hiOpen ? days < r.hi : days <= r.hi;
    return aboveLo && belowHi;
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
