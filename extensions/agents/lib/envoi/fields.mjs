// The fields of an application form, as the sender hands them to the mapping session: a stable key per field (given
// by the form's adapter), a clean label, the type, the required flag, the options, and a role. Plus the recruitment
// consent rule and the form signature that `submit` compares with the inspection. Pure.
import { createHash } from 'node:crypto';

/** Field = {key, label, type, required, options?, accept?, name?, role} */
export const ROLES = ['prenom', 'nom', 'email', 'telephone', 'civilite', 'cv', 'lettre', 'message', 'consentement', 'engagement', 'autre'];

// A box that commits the candidate beyond this application: never ticked by the sender.
export const ENGAGEMENT = /newsletter|futures? (opportunit|offres)|vous (communiquer|envoyer|proposer) d(es|'autres) offres|offres d'emploi qui correspondent|partenaires|tiers|third[- ]part|marketing|prospection|recevoir/i;
const CONSENT = /donn[ée]es personnelles|politique de confidentialit[ée]|traitement de (mes|vos) donn[ée]es|consent/i;
// Typographic apostrophes are read as straight ones, so « d’autres offres » is an engagement too.
const straight = (s) => String(s ?? '').replace(/[‘’ʼ]/g, "'");

// The step's consent must name the application itself. Data-processing wording alone, a bare « consent » or
// « politique de confidentialité » (a cookie banner, a site-wide notice) is not enough.
const APPLICATION = /candidature|recrutement|postuler|application|recruitment/i;
const COOKIE = /cookie|traceur/i;

// Engagements beyond the brief's list: talent pool, job alerts, commercial offers, other or future offers, terms
// of use of a service. Together with ENGAGEMENT, they make a box an engagement whatever else it says.
const MORE_ENGAGEMENT = /vivier|talent ?pool|alertes?\b|job alerts?|offres commerciales|commercial offers|conditions g[ée]n[ée]rales|terms (of use|of service|and conditions)|autres offres|other (jobs|offers|positions|opportunit)|future (jobs|offers|positions|opportunit)/i;
// Commitments a data clause can carry beyond this application: an account, keeping the data (or for how long),
// being contacted again, sharing (group, affiliates), visibility to other recruiters, a transfer outside the EU,
// joining a community. Fails closed: a retention clause « pour ma candidature » stops the send too.
const COMMITMENT = /cr[ée]ation d'un compte|cr[ée]er (un|mon|votre) compte|\baccounts?\b|conserv|\bkeep|\bkept\b|\bretain|retention|\b\d+\s*(mois|ans|ann[ée]es|months?|years?)\b|recontact|contact[ée]|\bcontacted\b|partag|\bgroupe?\b|filiales?|\bentit[ée]s\b|group companies|affiliates?|\bshar(e|ed|ing)\b|visible|other recruiters|autres recruteurs|transf[ée]r|hors de l'union|outside the e|communaut[ée]|community/i;
/** True when the label commits the candidate beyond this application (never ticked by the sender). Shared by both consent rules. */
export const isEngagement = (label) => { const l = straight(label); return ENGAGEMENT.test(l) || MORE_ENGAGEMENT.test(l) || COMMITMENT.test(l); };

/**
 * The preliminary step's consent (strict): consent to the processing of data that names the application, never a
 * cookie banner, never an engagement. A loose box on a posting page can be a cookie banner, hence the strictness.
 */
export function isRecruitmentConsent(label) {
  const l = straight(label);
  return CONSENT.test(l) && APPLICATION.test(l) && !isEngagement(l) && !COOKIE.test(l);
}

// Inside a recognised application form, a box about the handling of the applicant's personal data.
const DATA_CONSENT = /donn[ée]es personnelles|politique de confidentialit[ée]|traitement de (mes|vos) donn[ée]es|protection des donn[ée]es|\brgpd\b|\bgdpr\b|privacy (policy|notice)|personal data|consent/i;

/**
 * The consent role of a box inside a real <form> an adapter accepted: about the applicant's personal data (privacy
 * policy, RGPD, data processing, or the recruitment wording), and no engagement (the engagement wins when both are
 * in one label), no cookie.
 */
export function isFormConsent(label) {
  const l = straight(label);
  return (DATA_CONSENT.test(l) || isRecruitmentConsent(l)) && !isEngagement(l) && !COOKIE.test(l);
}

export const CV = /\bcv\b|curriculum|r[ée]sum[ée]|resume/i;
// A name, e-mail or phone that belongs to something or someone else than the candidate.
const OTHER_THING = /entreprise|soci[ée]t[ée]|employeur|\bcompany|employer|[ée]cole|\bschool|[ée]tablissement|\bformation|dipl[ôo]me|\bdegree|\bpostes?\b|job title|r[ée]f[ée]rent|referee|\bparrain|marraine|cooptation|referr|utilisateur|user ?name|contact d'urgence|emergency|\bmanager|responsable/i;
export const LETTER = /lettre de motivation|cover letter|motivation/i;
const MESSAGE = /^(votre )?message|commentaire|laissez un message|message pour/i;
const EMAIL = /e-?mail|courriel/i;
const PHONE = /t[ée]l[ée]phone|\bphone\b|mobile|portable/i;
const FIRST = /pr[ée]nom|first[ _-]?name/i;
const LAST = /^nom\b|nom de famille|last[ _-]?name|surname|^name$/i;
const CIVILITY = /civilit[ée]|civility|gender|^genre$|salutation/i;
const CIVILITY_OPTION = /^(madame|monsieur|mme|m\.?|mr\.?|mrs\.?|ms\.?|mx\.?|mademoiselle|mlle)$/i;

/** The label without the required marks « * », « Requis », « Obligatoire » (and « Required »). */
export const stripStar = (s) => String(s ?? '')
  .replace(/\*/g, '')
  .replace(/\b(Requis|Obligatoire|Required)\b\.?/gi, '')
  .replace(/\(\s*\)/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/** A label as a key: no marks, lower case, no accents, punctuation and spaces folded to one space, 80 characters. */
export const normLabel = (s) => stripStar(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80).trim();

/** The label a field is shown with: its own, else (a choice without a question) its options. */
export function fieldLabel(raw) {
  const own = stripStar(raw.label);
  if (own) return own;
  if (Array.isArray(raw.options) && raw.options.length && raw.options.every((x) => stripStar(x))) return raw.options.map(stripStar).join(' / ');
  return '';
}

function roleOf(raw, label) {
  const type = raw.type;
  const name = raw.name || '';
  const options = Array.isArray(raw.options) ? raw.options : [];
  if (type === 'checkbox') {
    const text = straight([label, ...options].join(' '));
    if (isEngagement(text)) return 'engagement';
    // Only a required box is the consent of this application; an optional one is left alone.
    if (options.length <= 1 && raw.required && isFormConsent(text)) return 'consentement';
    return 'autre';
  }
  if (type === 'file') {
    if (LETTER.test(label)) return 'lettre';
    if (CV.test(label)) return 'cv';
    return 'autre';
  }
  if (type === 'radio' || type === 'select' || type === 'combobox') {
    if (CIVILITY.test(label) || CIVILITY.test(name) || (options.length >= 2 && options.filter((x) => stripStar(x)).every((x) => CIVILITY_OPTION.test(stripStar(x))))) return 'civilite';
    return 'autre';
  }
  // An identity role only for the candidate's own details: « Nom de l'entreprise », « E-mail du référent »… are not.
  if (OTHER_THING.test(label) || (!label && OTHER_THING.test(name))) return LETTER.test(label) ? 'lettre' : MESSAGE.test(label) ? 'message' : 'autre';
  if (type === 'email' || EMAIL.test(label) || /e-?mail/i.test(name)) return 'email';
  if (type === 'tel' || PHONE.test(label) || /(^|[^a-z])(phone|tel|telephone|mobile)([^a-z]|$)/i.test(name)) return 'telephone';
  if (FIRST.test(label) || FIRST.test(name)) return 'prenom';
  if (LAST.test(label) || /^(nom|last[_-]?name|surname)$|\[last_name\]$/i.test(name)) return 'nom';
  if (LETTER.test(label)) return 'lettre';
  if (MESSAGE.test(label)) return 'message';
  return 'autre';
}

/**
 * The fields of a form read by page-read.mjs, keyed by the adapter: Field[] in the order of form.fields (so the
 * raw field, and its page mark, is form.fields[i]).
 */
export function normalizeFields(adapter, form) {
  return (form?.fields || []).map((raw, i) => {
    const label = fieldLabel(raw);
    const f = { key: adapter.fieldKey({ ...raw, label }, i), label, type: raw.type, required: Boolean(raw.required) };
    if (Array.isArray(raw.options)) f.options = raw.options.map((x) => String(x));
    if (raw.type === 'file') f.accept = raw.accept || '';
    if (raw.name) f.name = raw.name;
    f.role = roleOf(raw, label);
    return f;
  });
}

/** The first 16 hex characters of the sha256 of [{key, type, required, options}] sorted by key. */
export function formSignature(fields) {
  const rows = (fields || [])
    .map((f) => ({ key: String(f.key), type: String(f.type), required: Boolean(f.required), options: Array.isArray(f.options) ? f.options.map(String) : null }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
}
