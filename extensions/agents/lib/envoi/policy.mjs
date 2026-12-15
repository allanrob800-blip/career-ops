// The pure rules of the sender (spec extensions/docs/specs/2026-12-15-cap-postuler-design.md): which URLs it opens,
// which network requests the browser lets pass, the excluded sites, the verdict of an inspection and the check that
// the page is the posting of the report. No browser, no file, no network: the tests call them directly.
// Everything here fails closed: when a rule cannot be established, the form is not simple.
import { RAISONS } from '../envois.mjs';

// ATS vendors, by a trace in a host, an asset URL or a form marker (from the dry run, envoi-inspect.mjs).
const ATS = [
  ['Teamtailor', /teamtailor/i],
  ['SmartRecruiters', /smartrecruiters/i],
  ['Recruitee', /recruitee/i],
  ['Flatchr', /flatchr/i],
  ['Werecruit', /werecruit/i],
  ['SuccessFactors', /successfactors|sapsf|jobs2web|rmkcdn/i],
  ['Talentsoft', /talent-?soft|profils\.org/i],
  ['Welcome to the Jungle', /welcometothejungle|wttj/i],
  ['Ashby', /ashbyhq/i],
  ['Workday', /myworkdayjobs|myworkdaysite|workday\.com/i],
  ['Lever', /lever\.co\b/i],
  ['Greenhouse', /greenhouse\.io/i],
  ['Taleez', /taleez/i],
  ['Jobaffinity', /jobaffinity/i],
  ['Beetween', /beetween/i],
  ['DigitalRecruiters', /digitalrecruiters/i],
  ['Softy', /softy\.pro/i],
  ['Cornerstone', /csod\.com|cornerstoneondemand/i],
  ['iCIMS', /icims/i],
  ['Personio', /personio/i],
  ['JOIN', /\bjoin\.com/i],
  ['Breezy', /breezy\.hr/i],
  ['Magnet.work', /magnet\.work/i],
  ['Indeed', /indeed\./i],
  ['LinkedIn', /linkedin\.com\/jobs|linkedin\.com\/job/i],
];
// Form plugins: only named when no ATS vendor shows anywhere.
const PLUGINS = [
  ['Contact Form 7', /wpcf7/i],
  ['WP Job Manager', /wp-job-manager|job_application_form/i],
  ['Gravity Forms', /gform_|gravityforms/i],
];

/** The ATS (or form plugin) named by the first haystack that shows one, vendors before plugins; null when none. */
export function atsOf(haystacks) {
  for (const list of [ATS, PLUGINS]) {
    for (const h of haystacks) {
      if (!h) continue;
      for (const [name, re] of list) if (re.test(h)) return name;
    }
  }
  return null;
}

// Vendor endpoints only: a page URL that merely contains « captcha » is not a captcha.
export const CAPTCHA_URL = /recaptcha|hcaptcha\.com|challenges\.cloudflare\.com\/turnstile|friendlycaptcha|frcapi/i;
// Bot-protection services: their challenge replaces the page.
export const WALL_URL = /captcha-delivery\.com|datadome|awswaf\.com|challenges\.cloudflare\.com\/cdn-cgi|perimeterx|px-cdn|incapsula|imperva/i;

// Page wording (dry run).
export const CLOSED = /(cette |l'|l’)offre (n'est plus|n’est plus|a été pourvue|est expirée|est clôturée|est fermée)|n'est plus (disponible|en ligne)|n’est plus (disponible|en ligne)|offre expirée|offre (clôturée|pourvue)|annonce (expirée|n'est plus)|no longer (available|accepting|open)|job (has )?expired|position has been filled|this job is closed|page (introuvable|non trouvée)|page not found|n'existe (pas ou )?plus|n’existe (pas ou )?plus|pas pu trouver cette offre|offre (introuvable|supprimée)/i;
export const BOT_WALL = /just a moment|checking your browser|v[ée]rification de (votre )?navigateur|access denied|acc[eè]s (refus[ée]|interdit)|attention required|verify (that )?you are (a )?human|v[ée]rifiez que vous [eê]tes (un )?humain|request (was )?blocked|pardon our interruption|incapsula|datadome|are you a robot|acc[eè]s temporairement restreint/i;
export const LOGIN_WORDS = /connectez-vous|identifiez-vous|se connecter|cr[ée]er (un|votre|mon) compte|sign in|log in|login|mot de passe|password/i;
export const LOGIN_PATH = /(^|\/)(login|connexion|signin|sign-in|account|compte|mon-compte|auth|register|inscription)(\/|\.|$)/i;
export const LISTING_SEGMENT = /^(offres?|jobs?|emplois?|offres-d-?emploi|offres-demploi|carrieres?|careers?|recrutement|nous-rejoindre)$/i;

export const hostOf = (u) => { try { return new URL(u).host || null; } catch { return null; } };
const hostnameOf = (u) => { try { return new URL(u).hostname.toLowerCase() || null; } catch { return null; } };

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/** URLs the sender opens: https:, or http: to 127.0.0.1 / localhost (the test pages) only. */
export function isAllowedUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === 'https:') return Boolean(u.hostname);
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

// The excluded sites (spec « Formulaire simple »), by the code of their raison (RAISONS of lib/envois.mjs).
export const EXCLUDED_SITES = {
  'Welcome to the Jungle': 'site_compte',
  Ashby: 'site_robots',
  Workday: 'site_compte',
  Indeed: 'site_robots',
  LinkedIn: 'site_compte',
  SuccessFactors: 'site_compte',
};
const onDomain = (h, d) => h === d || h.endsWith(`.${d}`);
const SITE_BY_HOST = [
  ['Welcome to the Jungle', (h) => onDomain(h, 'welcometothejungle.com')],
  // jobs.ashbyhq.com, and any other host of the vendor.
  ['Ashby', (h) => onDomain(h, 'ashbyhq.com')],
  ['Workday', (h) => onDomain(h, 'myworkdayjobs.com') || onDomain(h, 'myworkdaysite.com')],
  // indeed.fr, fr.indeed.com…: « indeed » as a label of the host, the top-level domain aside.
  ['Indeed', (h) => h.split('.').slice(0, -1).includes('indeed')],
  ['LinkedIn', (h) => onDomain(h, 'linkedin.com')],
  ['SuccessFactors', (h) => /successfactors|sapsf|jobs2web/.test(h)],
];

/** The excluded site an URL is on, by its host: {name, code: 'site_compte'|'site_robots'}, or null. */
export function excludedSite(url) {
  const h = hostnameOf(url);
  if (!h) return null;
  for (const [name, test] of SITE_BY_HOST) if (test(h)) return { name, code: EXCLUDED_SITES[name] };
  return null;
}

/** The excluded site an ATS name stands for (a Workday frame inside an employer's page), or null. */
export const excludedAts = (ats) => (ats && Object.hasOwn(EXCLUDED_SITES, ats) ? { name: ats, code: EXCLUDED_SITES[ats] } : null);

// Hosts that receive the files of an ATS form (non-GET allowed in `submit`). Empty: the dry run showed none.
// An addition comes with its test.
export const UPLOAD_HOSTS = Object.freeze({ Teamtailor: Object.freeze([]), Flatchr: Object.freeze([]) });

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const has = (coll, h) => Boolean(coll) && (coll instanceof Set ? coll.has(h) : Array.isArray(coll) && coll.includes(h));

/**
 * What the browser does with a request: 'continue', 'record' (continue, and note the host) or 'abort'.
 * GET, HEAD and OPTIONS always pass. `inspect`: another method passes to a host the tab visited; elsewhere it
 * passes and is recorded unless it is a navigation (aborted). `submit` and `reveal`: only the `allowed` hosts.
 */
export function requestRule({ mode, method, host, isNavigation, visited, allowed }) {
  if (SAFE_METHODS.has(String(method).toUpperCase())) return 'continue';
  if (!host) return 'abort';
  if (mode === 'inspect') {
    if (has(visited, host)) return 'continue';
    return isNavigation ? 'abort' : 'record';
  }
  if (mode === 'submit' || mode === 'reveal') return has(allowed, host) ? 'continue' : 'abort';
  return 'abort';
}

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = (s) => fold(s).split(' ').filter(Boolean);
// A role word is on the page as itself, or with a short ending (commercial / commerciale, chargé / chargée).
const sameWord = (w, t) => w === t || (t.startsWith(w) && t.length - w.length <= 2) || (w.startsWith(t) && t.length >= 4 && w.length - t.length <= 2);

// The labels of a host, each folded without separators: « societe-exemple.teamtailor.com:443 » → societeexemple, teamtailor, com.
const hostLabels = (h) => String(h ?? '').toLowerCase().replace(/:\d+$/, '').split('.').map((l) => fold(l).replace(/ /g, '')).filter(Boolean);

/**
 * True when the page is the posting of the report: the company name (lower case, no accents or punctuation) is in
 * the title, the h1, the hiringOrganization of the JSON-LD or a whole label of a host, AND at least half the role words of 4 letters
 * or more are in the title, the h1 or the JSON-LD title. A role without such words compares all its words.
 */
export function sameOffer({ company, role } = {}, { title, h1, jobPosting, hosts } = {}) {
  const c = fold(company);
  if (!c) return false;
  const texts = [title, h1, jobPosting?.org].map(fold).filter(Boolean);
  const compactC = c.replace(/ /g, '');
  const companyFound = texts.some((t) => ` ${t} `.includes(` ${c} `))
    || (hosts || []).some((h) => hostLabels(h).includes(compactC));
  if (!companyFound) return false;
  const all = words(role);
  const long = all.filter((w) => w.length >= 4);
  const wanted = long.length ? long : all;
  if (!wanted.length) return false;
  const tokens = [title, h1, jobPosting?.title].flatMap(words);
  const found = wanted.filter((w) => tokens.some((t) => sameWord(w, t))).length;
  return found * 2 >= wanted.length;
}

const stop = (code, label = null) => {
  if (!Object.hasOwn(RAISONS, code)) throw new Error(`unknown code ${code}`);
  return { verdict: 'a_la_main', code, label };
};

/**
 * The verdict of an inspection, from what was observed (`o`, built by inspect.mjs). In order:
 * a refused URL → illisible; a local fault of the sender → erreur_interne; navigation failure → injoignable; entry timeout → delai; 404, 410 or closed wording →
 * ferme; bot wall → bloque; excluded site → site_compte | site_robots; login or password → compte; captcha →
 * captcha; a posting that is not the report's → autre_offre; listing page, form without button or without a safe
 * adapter → illisible; no form: a preliminary step cv or consentement → etape_prealable, another one → etape_inconnue,
 * nothing → illisible. Simple only when none of these holds.
 */
export function verdictOf(o) {
  if (o.bad_url) return stop('illisible');
  if (o.internal_error) return stop('erreur_interne');
  if (o.error) return stop('injoignable');
  if (o.timeout) return stop('delai');
  if (o.http_status === 404 || o.http_status === 410 || o.closed) return stop('ferme');
  if (o.bot_wall || (!o.form && o.wall_requests?.length)) return stop('bloque');
  if (o.excluded) return stop(o.excluded.code);
  if (o.login_wall || o.form?.hasPassword) return stop('compte');
  if (o.captcha?.length) return stop('captcha');
  if (o.listing) return stop('illisible');
  if (o.same_offer !== true) return stop('autre_offre');
  if (o.form) {
    if (!o.form.submit || !o.adapter || o.unsafe) return stop('illisible');
    return { verdict: 'simple', code: null, label: null };
  }
  if (o.prealable) {
    if (o.prealable.kind === 'cv' || o.prealable.kind === 'consentement') return { verdict: 'etape_prealable', code: null, label: o.prealable.label ?? null };
    return stop('etape_inconnue', o.prealable.label ?? null);
  }
  return stop('illisible');
}
