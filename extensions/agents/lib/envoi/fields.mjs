// The fields of an application form, as the sender hands them to the mapping session: a stable key per field (given
// by the form's adapter), a clean label, the type, the required flag, the options, and a role. Plus the recruitment
// consent rule and the form signature that `submit` compares with the inspection. Pure.
//
// The role is what the mapping trusts: the one box the sender ticks is the `consentement` box, and the candidate's
// name, e-mail and phone go only into the fields of their role. So both rules are positive definitions: a label
// gets a role only when it is made of what the role is. Anything else is `autre`, the send stops and the candidate
// decides (« question sans réponse sûre »). Failing closed is the contract; these rules never list what to refuse.
import { createHash } from 'node:crypto';

/** Field = {key, label, type, required, options?, accept?, name?, role} */
export const ROLES = ['prenom', 'nom', 'email', 'telephone', 'civilite', 'cv', 'lettre', 'message', 'consentement', 'engagement', 'autre'];

// Labels are read by page-read.mjs up to these lengths. A box label (checkbox, radio) is read in full: the
// commitment of a clause often comes last. A label that reaches its cap was cut, and what follows is unknown: a box
// gets no role, and neither does a field whose role depends on its whole label (identity, civility).
export const LABEL_CAP = 160;
export const BOX_LABEL_CAP = 2000;
const isBox = (type) => type === 'checkbox' || type === 'radio';
/** True when the label of the raw field, or of one of its options for a box, reaches the length it was read up to. */
export function reachedCap(raw) {
  const cap = isBox(raw?.type) ? BOX_LABEL_CAP : LABEL_CAP;
  if (String(raw?.label ?? '').length >= cap) return true;
  return isBox(raw?.type) && Array.isArray(raw.options) && raw.options.some((x) => String(x ?? '').length >= cap);
}

// Typographic apostrophes are read as straight ones, so « d’autres offres » is an engagement too.
const straight = (s) => String(s ?? '').replace(/[‘’ʼ`´]/g, "'");
// Lower case, no accents, straight apostrophes. Punctuation stays: the engagement wording uses it.
const fold = (s) => straight(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// The words of a text. EMPLOYER stands for the posting's company once `withEmployer` replaced its name.
const EMPLOYER = '§';
const wordsOf = (s) => fold(s).split(/[^a-z0-9§]+/).filter(Boolean);

// A box that commits the candidate beyond this application: never ticked by the sender.
export const ENGAGEMENT = /newsletter|futures? (opportunit|offres)|vous (communiquer|envoyer|proposer) d(es|'autres) offres|offres d'emploi qui correspondent|partenaires|tiers|third[- ]part|marketing|prospection|recevoir/i;
// Engagements beyond the brief's list: talent pool, job alerts, commercial offers, other or future offers, terms
// of use of a service.
const MORE_ENGAGEMENT = /vivier|talent ?pool|alertes?\b|job alerts?|offres commerciales|commercial offers|conditions g[ée]n[ée]rales|terms (of use|of service|and conditions)|autres offres|other (jobs|offers|positions|opportunit)|future (jobs|offers|positions|opportunit)/i;
// Commitments a data clause can carry beyond this application: an account, keeping the data (or for how long),
// being contacted again, sharing (group, affiliates), visibility to other recruiters, a transfer outside the EU,
// joining a community.
const COMMITMENT = /cr[ée]ation d'un compte|cr[ée]er (un|mon|votre) compte|\baccounts?\b|conserv|\bkeep|\bkept\b|\bretain|retention|\b\d+\s*(mois|ans|ann[ée]es|months?|years?)\b|recontact|contact[ée]|\bcontacted\b|partag|\bgroupe?\b|filiales?|\bentit[ée]s\b|group companies|affiliates?|\bshar(e|ed|ing)\b|visible|other recruiters|autres recruteurs|transf[ée]r|hors de l'union|outside the e|communaut[ée]|community/i;
const engagementWording = (folded) => ENGAGEMENT.test(folded) || MORE_ENGAGEMENT.test(folded) || COMMITMENT.test(folded);

// The employer of the posting. Its name is taken out of a label before the label is judged, with the legal forms
// and « Groupe » that stand around it: « Groupe Exemple », « la société Exemple », « Exemple SAS » are the employer
// « Exemple » (and the other way round). Only whole words match. A name that itself reads as a commitment
// (« Newsletter », « Partenaires ») is never taken out. No company known: nothing is taken out, so a label that
// names a company keeps a word the consent rule does not know, and is not consent. The employer is known by its
// name only: « mon employeur », « votre entreprise », « the company » name nobody, and are not consent either.
const LEGAL_FORMS = ['groupe', 'group', 'societe', 'entreprise', 'ste', 'sas', 'sasu', 'sa', 'sarl', 'eurl', 'snc', 'scop', 'sca', 'selarl', 'gie',
  'inc', 'ltd', 'llc', 'gmbh', 'plc', 'holding', 'cie', 'compagnie', 'corp', 'corporation', 'co'];
function employerPattern(company) {
  const name = wordsOf(String(company ?? '').replaceAll(EMPLOYER, ' '));
  while (name.length && LEGAL_FORMS.includes(name[0])) name.shift();
  while (name.length && LEGAL_FORMS.includes(name.at(-1))) name.pop();
  if (name.join('').length < 2 || engagementWording(name.join(' '))) return null;
  const legal = `(?:${LEGAL_FORMS.join('|')})`;
  const gap = '[^a-z0-9]+';
  return new RegExp(`(?<![a-z0-9])(?:${legal}${gap})*${name.join(gap)}(?:${gap}${legal})*(?![a-z0-9])`, 'g');
}
/** The label folded (lower case, no accents), with the name of the posting's company replaced by EMPLOYER. */
function withEmployer(label, company) {
  const text = fold(label).replaceAll(EMPLOYER, ' ');
  const re = employerPattern(company);
  return re ? text.replace(re, ` ${EMPLOYER} `) : text;
}

/**
 * True when the label commits the candidate beyond this application (never ticked by the sender). Shared by both
 * consent rules: an engagement always wins. The employer's own name is not an engagement (« Groupe Exemple »).
 */
export const isEngagement = (label, { company } = {}) => engagementWording(withEmployer(label, company));

// ---------------------------------------------------------------------------------------------
// Consent, as a positive definition. The whole label must be made of nothing but: an acceptance; what is accepted
// (the privacy policy, the processing or use of the applicant's personal data, RGPD wording); optionally the
// purpose of THIS application; optionally the employer of the posting; function words. Each kind is a closed list
// of phrases, taken out of the label one kind after the other; what is left must be function words only. Any other
// word (a second purpose, another recipient, a duration, a negation, a company that is not the employer) leaves
// something behind, and the label is not consent. Phrases are written on the folded words, joined by one space.
const phrases = (...alts) => new RegExp(`(?<= )(?:${alts.join('|')})(?= )`, 'g');
// This application, this recruitment, this job: never « a », « other », « future » or a plural.
const THIS_FR = "(?:ma|cette|la presente) candidature|ce (?:processus de )?recrutement|ce poste|cette offre(?: d emploi)?";
const THIS_EN = '(?:this|my|the present|the current) (?:job )?application|this (?:position|role|job|vacancy|job opening|recruitment(?: process)?)';
// « En soumettant ma candidature, … »: says how the consent is given, and names the application.
const BY_APPLYING = phrases(
  'en (?:soumettant|envoyant|validant|deposant) (?:ma|cette) candidature', 'en postulant(?: a (?:cette offre(?: d emploi)?|ce poste))?',
  'by (?:submitting|sending) (?:this|my) (?:job )?application', 'by applying(?: (?:for|to) this (?:position|role|job|vacancy))?',
);
const BY_TICKING = phrases('en cochant cette case', 'en (?:soumettant|envoyant|validant) ce formulaire', 'by (?:ticking|checking) this box', 'by (?:submitting|sending) this form');
// The purpose, when it is this application.
const PURPOSE = phrases(
  `(?:pour|afin de|en vue de|aux fins de)(?: (?:traiter|etudier|examiner|gerer|evaluer))? (?:${THIS_FR})`,
  `(?:pour|aux fins de|en vue de) (?:le traitement|la gestion|l etude|l examen|l evaluation) de (?:${THIS_FR})`,
  `dans le cadre (?:de|du traitement de|de la gestion de|de l etude de|de l examen de) (?:${THIS_FR})`,
  `(?:for|for the purposes? of|in connection with|in relation to|as part of|in the context of)(?: (?:processing|handling|reviewing|assessing|evaluating|considering))? (?:${THIS_EN})`,
  `(?:to|in order to) (?:process|handle|review|assess|evaluate|consider) (?:${THIS_EN})`,
);
// « … traite ma candidature », « processing my application »: what is accepted and its purpose in one.
const APPLICATION_HANDLED = phrases(
  `(?:le traitement|la gestion|l etude|l examen) de (?:${THIS_FR})`, `(?:traite|traiter|etudie|etudier|examine|examiner) (?:${THIS_FR})`,
  `(?:processing|handling|reviewing)(?: of)? (?:${THIS_EN})`, `(?:process|processes|handle|handles|review|reviews) (?:${THIS_EN})`,
);
const ACCEPTANCE = phrases(
  'j ai(?: bien)? (?:lu|pris connaissance)(?: et compris)?(?: et(?: j)? accepte)?',
  '(?:je reconnais|je declare|je confirme|j atteste) avoir(?: bien)? (?:lu|pris connaissance)(?: et compris)?(?: et (?:accepte|accepter))?',
  'j accepte', 'je consens', 'j autorise', 'je donne mon (?:consentement|accord)(?: expres| explicite)?',
  'i (?:hereby )?(?:accept|agree|consent)', 'i give my consent',
  'i (?:acknowledge|confirm)(?: that)?(?: i have read(?: and understood)?)?',
  'i have read(?: and understood)?(?: and(?: i)? (?:accept|agree|consent))?',
);
const PERSONAL = '(?: personnelles| a caractere personnel)?';
const POLICY = phrases(
  `politique(?: de| relative a la) (?:confidentialite|protection des donnees${PERSONAL}|protection de la vie privee)(?: (?:des )?candidats)?`,
  `(?:charte|notice|declaration|mention|mentions)(?: d information)? (?:de|sur la|relative a la|relatives a la) (?:confidentialite|protection des donnees${PERSONAL})`,
  '(?:notice|mention|mentions) d information rgpd', 'reglement general sur la protection des donnees', 'rgpd',
  '(?:candidate )?(?:privacy|data protection|data privacy) (?:policy|notice|statement)', 'general data protection regulation', 'gdpr',
);
// The heading a group of one box stands under (« Protection des données »), at the very start of its text. It is
// no acceptance and nothing accepted.
const HEADING = new RegExp(`^ (?:protection des donnees${PERSONAL}|confidentialite|data protection|privacy)(?= )(?! (?:policy|notice|statement) )`);
const DATA = phrases(
  `(?:mes|vos|les|ces|des) donnees${PERSONAL}(?: me concernant| que je fournis)?`, '(?:mes|vos|les|ces|des) informations personnelles(?: me concernant)?',
  '(?:my|the|your) personal (?:data|information|details)', 'my data', 'personal (?:data|information)',
);
const AS_DESCRIBED = phrases(
  '(?:tel|telle|tels|telles) que? (?:decrit|decrite|decrits|decrites|indique|indiquee|prevu|prevue|defini|definie)',
  'as (?:described|set out|stated|outlined|explained|detailed)',
);
// To process, to use, to collect: what « processing of personal data » says, as a verb or a noun.
const PROCESSING = new Set(('traitement traitements traite traites traitee traitees traiter traitent utilisation utilise utilises utilisee utilisees '
  + 'utiliser utilisent collecte collectes collectee collectees collecter collectent '
  + 'processing process processes processed use uses used using collection collect collects collected collecting').split(' '));
// Function words, and the bare noun « consentement ». No negation, no condition, no « autre », « tout », « futur »,
// no number, no noun that could be someone: those change what is accepted, or who receives it.
const FUNCTION_WORDS = new Set(('oui je j ai et que qu le la les l de d du des a au aux en par pour dans sur mes ma mon vos votre notre nos sa son ses ce cette ces '
  + 'selon conformement conforme conformite avec ainsi soient soit sont est y ci dessus bien consentement '
  + 'yes i the of and to by my for in with this its that be is are as on your our have has been being s it which under hereby '
  + 'accordance compliance consent').split(' '));

// A company's name does not follow a plural or possessive determiner: « nos partenaires », « les alertes » are
// common nouns, even when the posting's company happens to be called so.
const NOT_A_NAME = new RegExp(`(?<= (?:les|des|nos|vos|mes|ses|ces|aux|leurs?|notre|votre|mon|ma|son|our|your|my|their|these|those|other|any|all|some) )${EMPLOYER}`, 'g');

/** What the label is made of: {consent: nothing but a consent, application: it names this application}. */
function consentOf(label, company) {
  let t = ` ${wordsOf(withEmployer(label, company)).join(' ')} `.replace(NOT_A_NAME, '?');
  const take = (re) => { const before = t; t = t.replace(re, '|'); return t !== before; };
  take(HEADING);
  const byApplying = take(BY_APPLYING);
  take(BY_TICKING);
  const purpose = take(PURPOSE);
  const handled = take(APPLICATION_HANDLED);
  const acceptance = take(ACCEPTANCE);
  const policy = take(POLICY);
  const data = take(DATA);
  take(AS_DESCRIBED);
  // What is left: the employer, processing words and function words pass; any other word is something else.
  const rest = t.split(' ').filter((w) => w && w !== '|' && w !== EMPLOYER && !PROCESSING.has(w) && !FUNCTION_WORDS.has(w));
  return { consent: acceptance && (policy || data || handled) && rest.length === 0, application: byApplying || purpose || handled };
}

/**
 * The consent of a box inside a real <form> an adapter accepted: an acceptance of the privacy policy or of the
 * processing of the applicant's personal data, for this application and by the employer of the posting (`company`)
 * when the label says for what and by whom, and nothing else. An engagement always wins.
 */
export function isFormConsent(label, { company } = {}) {
  return consentOf(label, company).consent && !isEngagement(label, { company });
}

/**
 * The preliminary step's consent: the same positive test, and the label must name the application (a loose box on
 * a posting page can be a cookie banner or a site-wide notice).
 */
export function isRecruitmentConsent(label, { company } = {}) {
  const c = consentOf(label, company);
  return c.consent && c.application && !isEngagement(label, { company });
}

export const CV = /\bcv\b|curriculum|r[ée]sum[ée]|resume/i;
export const LETTER = /lettre de motivation|cover letter|motivation/i;
const MESSAGE = /^(votre )?message|commentaire|laissez un message|message pour/i;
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

// ---------------------------------------------------------------------------------------------
// Identity roles, as a positive definition. A field is the candidate's first name, last name, e-mail or phone only
// when its label, without its star and its parentheses, IS that field (« Nom », « Nom de famille », « Votre
// adresse e-mail », « Numéro de téléphone »…). Any other label, « Nom de … », « E-mail du … », « Nom complet », is
// `autre`. A field without a label of its own takes the role its name or autocomplete attribute gives. A label
// and an attribute that disagree give no role, and the input type alone gives none.
// A parenthesis that says whose the field is (« Nom (du représentant légal) ») belongs to the label; any other
// one (« (poste fixe ou mobile) », « (tel qu'il figure sur votre diplôme) ») is dropped.
const WHOSE = /^(?:d'|de l'|(?:du|des|de (?:la|votre|vos|ton|ta|tes|son|sa|ses|notre|nos|mon|ma|mes|leurs?|cet|cette|ce)|(?:of|for) (?:the|your|an?|my|his|her|their))(?![a-z0-9]))/;
function dropParentheses(s) {
  let text = String(s ?? '');
  // Innermost first. A parenthesis that is kept becomes « [ … ] »: its words stay in the label.
  for (let i = 0; i < 5; i++) {
    const next = text.replace(/\(([^()]*)\)/g, (all, inner) => (WHOSE.test(fold(inner).trim()) ? `[${inner}]` : ' '));
    if (next === text) break;
    text = next;
  }
  return text;
}
/** The label as the words to compare: no star, no parenthesis, folded. */
const ownLabel = (label) => wordsOf(dropParentheses(stripStar(label)).replaceAll(EMPLOYER, ' ')).join(' ');
const MINE = '(?:votre |vos |ton |mon |your |my )?';
const NUMBER_OF = '(?:(?:numero|n|no) de )?';
const whole = (alts) => new RegExp(`^${MINE}(?:${alts})$`);
const IDENTITY_LABEL = {
  prenom: whole('prenoms?|first name|firstname|given name|forename'),
  nom: whole('nom|nom de famille|nom d usage|nom usuel|last name|lastname|family name|surname'),
  email: whole('(?:(?:adresse (?:de )?)?(?:e mail|email|mail|courriel)|adresse electronique|adresse de messagerie|(?:e mail|email) address)(?: personnel| personnelle)?'),
  telephone: whole(`${NUMBER_OF}(?:telephone|tel)(?: portable| mobile)?|${NUMBER_OF}(?:portable|mobile)|(?:mobile |cell |tele)?phone(?: number)?|(?:mobile|cell)(?: number)?`),
};
const CIVILITY_LABEL = whole('civilite|civility|genre|gender|salutation');
// « Vous êtes : ○ Madame ○ Monsieur », « Titre »: a lead-in that names nobody else. The options then decide.
const LEAD_IN = /^(?:vous etes|je suis|titre|you are|i am|title)$/;
const labelRole = (own) => Object.keys(IDENTITY_LABEL).find((r) => IDENTITY_LABEL[r].test(own)) || null;

// The attributes. A name says so by its last part (« first_name », « candidate[email] », « candidate.phone »),
// and only when what stands before it is the candidate (« referent[email] » is someone else's).
const OTHER = 'other'; // an attribute that says the field is something else (a full name, a user name…)
const NAME_PART = {
  prenom: ['firstname', 'prenom', 'givenname', 'forename'],
  nom: ['lastname', 'nom', 'familyname', 'surname', 'nomdefamille'],
  email: ['email', 'mail', 'courriel', 'emailaddress', 'adresseemail', 'adressemail'],
  telephone: ['phone', 'telephone', 'tel', 'mobile', 'portable', 'phonenumber', 'mobilephone', 'cellphone', 'telephoneportable', 'numerodetelephone'],
  civilite: ['civilite', 'civility', 'gender', 'genre', 'salutation'],
  [OTHER]: ['name', 'fullname', 'yourname', 'nomcomplet', 'nomprenom', 'prenomnom', 'username', 'login'],
};
const CANDIDATE_PATH = new Set(['candidate', 'candidat', 'candidature', 'applicant', 'application', 'jobapplication', 'postulant']);
function nameRole(name) {
  const parts = fold(name).split(/[[\].]+/).map((p) => p.replace(/[^a-z0-9]/g, '')).filter(Boolean);
  const last = parts.pop();
  if (!last) return null;
  const role = Object.keys(NAME_PART).find((r) => NAME_PART[r].includes(last)) || null;
  if (role && !parts.every((p) => CANDIDATE_PATH.has(p))) return OTHER;
  return role;
}
const AUTOCOMPLETE = { 'given-name': 'prenom', 'family-name': 'nom', email: 'email', tel: 'telephone', 'tel-national': 'telephone',
  name: OTHER, nickname: OTHER, username: OTHER, 'additional-name': OTHER, organization: OTHER, 'organization-title': OTHER };
function autocompleteRole(value) {
  const tokens = fold(value).split(/\s+/).filter((t) => t && !t.startsWith('section-'));
  const last = tokens.pop();
  if (!last || !Object.hasOwn(AUTOCOMPLETE, last)) return null;
  // « work email », « shipping given-name »: not said to be the candidate's own.
  return tokens.every((t) => t === 'home' || t === 'mobile') ? AUTOCOMPLETE[last] : null;
}
// The input types each identity role can be typed into.
const IDENTITY_TYPES = { prenom: ['text'], nom: ['text'], email: ['email', 'text'], telephone: ['tel', 'text'] };

const ONE_PER_FORM = ['prenom', 'nom', 'email', 'telephone', 'civilite'];

/** The identity role of a text-like field, or null. */
function identityRole(raw) {
  if (reachedCap(raw)) return null;
  const own = ownLabel(raw.label);
  // Without a label, the reader falls back to the name: that echo is not a label of its own.
  const labelled = own !== '' && own !== wordsOf(raw.name).join(' ');
  const byLabel = labelRole(own);
  if (labelled && !byLabel) return null;
  const said = [byLabel, nameRole(raw.name), autocompleteRole(raw.autocomplete)].filter(Boolean);
  const role = said[0];
  if (!role || said.some((r) => r !== role) || !IDENTITY_TYPES[role]?.includes(raw.type)) return null;
  // An e-mail or phone input holds nothing else.
  if ((raw.type === 'email' && role !== 'email') || (raw.type === 'tel' && role !== 'telephone')) return null;
  return role;
}

/** True when a choice is the candidate's civility: by its label, else (no label, or a lead-in) by its options or its name. */
function isCivility(raw, options) {
  if (reachedCap(raw)) return false;
  const own = ownLabel(raw.label);
  const byName = nameRole(raw.name);
  if (byName && byName !== 'civilite') return false;
  if (CIVILITY_LABEL.test(own)) return true;
  if (own !== '' && own !== wordsOf(raw.name).join(' ') && !LEAD_IN.test(own)) return false;
  const shown = options.map(stripStar).filter(Boolean);
  return byName === 'civilite' || (shown.length >= 2 && shown.every((x) => CIVILITY_OPTION.test(x)));
}

function roleOf(raw, label, { company } = {}) {
  const type = raw.type;
  const options = Array.isArray(raw.options) ? raw.options : [];
  // A box whose label was cut says nothing sure.
  if (isBox(type) && reachedCap(raw)) return 'autre';
  if (type === 'checkbox') {
    const text = stripStar([raw.label, ...options].join(' '));
    if (isEngagement(text, { company })) return 'engagement';
    // One box, required, and nothing but the consent of this application. An optional one is left alone.
    if (options.length <= 1 && raw.required && isFormConsent(text, { company })) return 'consentement';
    return 'autre';
  }
  if (type === 'file') {
    if (LETTER.test(label)) return 'lettre';
    if (CV.test(label)) return 'cv';
    return 'autre';
  }
  if (type === 'radio' || type === 'select' || type === 'combobox') return isCivility(raw, options) ? 'civilite' : 'autre';
  const identity = identityRole(raw);
  if (identity) return identity;
  if (LETTER.test(label)) return 'lettre';
  if (MESSAGE.test(label)) return 'message';
  return 'autre';
}

/**
 * The fields of a form read by page-read.mjs, keyed by the adapter: Field[] in the order of form.fields (so the
 * raw field, and its page mark, is form.fields[i]). `company` is the posting's company: without it, a consent that
 * names the employer is not recognised (it fails closed).
 */
export function normalizeFields(adapter, form, { company } = {}) {
  const fields = (form?.fields || []).map((raw, i) => {
    const label = fieldLabel(raw);
    const f = { key: adapter.fieldKey({ ...raw, label }, i), label, type: raw.type, required: Boolean(raw.required) };
    if (Array.isArray(raw.options)) f.options = raw.options.map((x) => String(x));
    if (raw.type === 'file') f.accept = raw.accept || '';
    if (raw.name) f.name = raw.name;
    f.role = roleOf(raw, label, { company });
    return f;
  });
  // The candidate has one first name, one last name, one e-mail, one phone, one civility. Two fields of one of
  // these roles (« Nom » under « Vos coordonnées » and « Nom » under « Personne à prévenir ») cannot both be the
  // candidate's, and the labels do not say which one is: neither gets the role.
  for (const role of ONE_PER_FORM) {
    const same = fields.filter((f) => f.role === role);
    if (same.length > 1) for (const f of same) f.role = 'autre';
  }
  return fields;
}

/** The first 16 hex characters of the sha256 of [{key, type, required, options}] sorted by key. */
export function formSignature(fields) {
  const rows = (fields || [])
    .map((f) => ({ key: String(f.key), type: String(f.type), required: Boolean(f.required), options: Array.isArray(f.options) ? f.options.map(String) : null }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
}
