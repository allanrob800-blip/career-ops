// The pure rules of the sender (extensions/agents/lib/envoi/): network requests, excluded sites, the verdict of an
// inspection, the same-posting check, recruitment consent and the form signature. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  requestRule, excludedSite, isAllowedUrl, verdictOf, sameOffer, atsOf, UPLOAD_HOSTS,
} from '../lib/envoi/policy.mjs';
import { isRecruitmentConsent, isFormConsent, isEngagement, formSignature, normalizeFields, BOX_LABEL_CAP, LABEL_CAP } from '../lib/envoi/fields.mjs';
import { prealableOf, prealableField } from '../lib/envoi/page-read.mjs';
import { RAISONS } from '../lib/envois.mjs';
import { pickAdapter, ADAPTERS } from '../lib/envoi/adapters/index.mjs';

test('requestRule: inspect records offsite posts, submit aborts them', () => {
  const visited = new Set(['emploi.exemple.fr']);
  const allowed = new Set(['emploi.exemple.fr', 'formulaire.exemple.fr']);
  for (const mode of ['inspect', 'submit', 'reveal']) {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      assert.equal(requestRule({ mode, method, host: 'ailleurs.example', isNavigation: true, visited, allowed }), 'continue', `${mode} ${method}`);
    }
  }
  // inspect: a visited host passes, another non-navigation request passes and is recorded, a navigation is aborted.
  assert.equal(requestRule({ mode: 'inspect', method: 'POST', host: 'emploi.exemple.fr', isNavigation: true, visited, allowed }), 'continue');
  assert.equal(requestRule({ mode: 'inspect', method: 'POST', host: 'mesure.example', isNavigation: false, visited, allowed }), 'record');
  assert.equal(requestRule({ mode: 'inspect', method: 'PUT', host: 'mesure.example', isNavigation: true, visited, allowed }), 'abort');
  // submit and reveal: only the allowed hosts.
  for (const mode of ['submit', 'reveal']) {
    assert.equal(requestRule({ mode, method: 'POST', host: 'formulaire.exemple.fr', isNavigation: false, visited, allowed }), 'continue');
    assert.equal(requestRule({ mode, method: 'POST', host: 'mesure.example', isNavigation: false, visited, allowed }), 'abort');
    assert.equal(requestRule({ mode, method: 'POST', host: 'mesure.example', isNavigation: true, visited, allowed }), 'abort');
    // A visited host is not an allowed one.
    assert.equal(requestRule({ mode, method: 'POST', host: 'vu.example', isNavigation: false, visited: new Set(['vu.example']), allowed }), 'abort');
  }
  // Arrays work as sets; an unknown mode or a missing host fails closed.
  assert.equal(requestRule({ mode: 'submit', method: 'POST', host: 'formulaire.exemple.fr', isNavigation: false, visited: [], allowed: ['formulaire.exemple.fr'] }), 'continue');
  assert.equal(requestRule({ mode: 'autre', method: 'POST', host: 'emploi.exemple.fr', isNavigation: false, visited, allowed }), 'abort');
  assert.equal(requestRule({ mode: 'inspect', method: 'POST', host: null, isNavigation: true, visited, allowed }), 'abort');
  assert.deepEqual(UPLOAD_HOSTS, { Teamtailor: [], Flatchr: [] });
});

test('excludedSite names the six sites and their raison', () => {
  const cases = [
    ['https://www.welcometothejungle.com/fr/companies/exemple/jobs/commercial', 'Welcome to the Jungle', 'site_compte'],
    ['https://jobs.ashbyhq.com/exemple/123', 'Ashby', 'site_robots'],
    ['https://exemple.wd3.myworkdayjobs.com/fr-FR/Exemple/job/1', 'Workday', 'site_compte'],
    ['https://wd3.myworkdaysite.com/recruiting/exemple/job/1', 'Workday', 'site_compte'],
    ['https://fr.indeed.com/viewjob?jk=1', 'Indeed', 'site_robots'],
    ['https://indeed.fr/emplois', 'Indeed', 'site_robots'],
    ['https://www.linkedin.com/jobs/view/1', 'LinkedIn', 'site_compte'],
    ['https://linkedin.com/jobs/view/1', 'LinkedIn', 'site_compte'],
    ['https://career5.successfactors.eu/career?company=exemple', 'SuccessFactors', 'site_compte'],
    ['https://exemple.sapsf.eu/careers', 'SuccessFactors', 'site_compte'],
    ['https://emploi.jobs2web.com/job/1', 'SuccessFactors', 'site_compte'],
  ];
  for (const [url, name, code] of cases) {
    assert.deepEqual(excludedSite(url), { name, code }, url);
    assert.ok(RAISONS[code], code);
  }
  assert.equal(RAISONS.site_compte.texte, 'ce site demande un compte');
  assert.equal(RAISONS.site_robots.texte, 'ce site refuse les envois automatiques');
  for (const url of ['https://exemple.teamtailor.com/jobs/1', 'https://careers.exemple.fr/offre', 'https://notlinkedin.com/x',
    'https://exemple.fr/?ref=linkedin.com', 'pas une url']) {
    assert.equal(excludedSite(url), null, url);
  }
});

test('isAllowedUrl refuses http outside loopback', () => {
  assert.equal(isAllowedUrl('https://emploi.exemple.fr/offre'), true);
  assert.equal(isAllowedUrl('http://127.0.0.1:8080/offre'), true);
  assert.equal(isAllowedUrl('http://localhost:3000/'), true);
  for (const u of ['http://emploi.exemple.fr/offre', 'http://127.0.0.1.exemple.fr/', 'ftp://exemple.fr/', 'file:///etc/passwd',
    'javascript:alert(1)', 'data:text/html,x', 'mailto:rh@exemple.fr', '', null, 'pas une url']) {
    assert.equal(isAllowedUrl(u), false, String(u));
  }
});

test('verdictOf order', () => {
  const form = { fields: [], submit: 'Envoyer', hasPassword: false };
  const o = { captcha: [], wall_requests: [], form, adapter: 'générique', same_offer: true };
  const code = (x) => verdictOf(x).code;
  assert.deepEqual(verdictOf(o), { verdict: 'simple', code: null, label: null });
  assert.equal(code({ ...o, error: 'navigation failed' }), 'injoignable');
  assert.equal(code({ ...o, timeout: true }), 'delai');
  assert.equal(code({ ...o, http_status: 410 }), 'ferme');
  assert.equal(code({ ...o, http_status: 404, bot_wall: 'x' }), 'ferme');
  assert.equal(code({ ...o, closed: "cette offre n'est plus disponible" }), 'ferme');
  assert.equal(code({ ...o, bot_wall: 'HTTP 403' }), 'bloque');
  assert.equal(code({ ...o, form: null, wall_requests: ['ct.captcha-delivery.com'] }), 'bloque');
  assert.equal(code({ ...o, bot_wall: 'HTTP 403', excluded: { name: 'Ashby', code: 'site_robots' } }), 'bloque');
  assert.equal(code({ ...o, excluded: { name: 'Workday', code: 'site_compte' }, captcha: ['x'], login_wall: 'y' }), 'site_compte');
  assert.equal(code({ ...o, excluded: { name: 'Indeed', code: 'site_robots' } }), 'site_robots');
  assert.equal(code({ ...o, login_wall: 'x', captcha: ['y'] }), 'compte');
  assert.equal(code({ ...o, form: { ...form, hasPassword: true } }), 'compte');
  assert.equal(code({ ...o, captcha: ['script recaptcha'], same_offer: false }), 'captcha');
  assert.equal(code({ ...o, same_offer: false }), 'autre_offre');
  assert.equal(code({ ...o, same_offer: undefined }), 'autre_offre'); // not established: not the same posting
  assert.equal(code({ ...o, listing: 'listing page /offres' }), 'illisible');
  assert.equal(code({ ...o, listing: 'listing page /offres', same_offer: false }), 'illisible');
  assert.equal(code({ ...o, form: { ...form, submit: null } }), 'illisible');
  assert.equal(code({ ...o, adapter: null }), 'illisible');
  assert.equal(code({ ...o, unsafe: 'two fields share a key' }), 'illisible');
  assert.equal(code({ ...o, form: null, refused_submit: 'Je postule' }), 'illisible');
  assert.equal(code({ ...o, form: null }), 'illisible');
  assert.equal(code({ ...o, bad_url: true }), 'illisible');
  // A local fault is not an unreachable site, and it comes before what was (partly) observed.
  assert.equal(code({ ...o, internal_error: 'inspection failed: no such file', error: 'x', captcha: ['y'] }), 'erreur_interne');
  assert.equal(RAISONS.erreur_interne.reessai, true);
  assert.deepEqual(verdictOf({ ...o, form: null, prealable: { kind: 'cv', label: 'Déposez votre CV' } }),
    { verdict: 'etape_prealable', code: null, label: 'Déposez votre CV' });
  assert.equal(verdictOf({ ...o, form: null, prealable: { kind: 'consentement', label: 'x' } }).verdict, 'etape_prealable');
  assert.deepEqual(verdictOf({ ...o, form: null, prealable: { kind: 'autre', label: 'Ville' } }),
    { verdict: 'a_la_main', code: 'etape_inconnue', label: 'Ville' });
  // A captcha beside a preliminary step stops first.
  assert.equal(code({ ...o, form: null, prealable: { kind: 'cv', label: 'CV' }, captcha: ['x'] }), 'captcha');
  // Every a_la_main code is a known raison.
  for (const x of [{ ...o, error: 'x' }, { ...o, timeout: true }, { ...o, closed: 'x' }, { ...o, bot_wall: 'x' }, { ...o, login_wall: 'x' },
    { ...o, captcha: ['x'] }, { ...o, same_offer: false }, { ...o, adapter: null }, { ...o, internal_error: 'x' }]) {
    const v = verdictOf(x);
    assert.equal(v.verdict, 'a_la_main');
    assert.ok(Object.hasOwn(RAISONS, v.code), v.code);
  }
  assert.equal(atsOf([null, 'careers.exemple.teamtailor.com']), 'Teamtailor');
  assert.equal(atsOf(['exemple.fr']), null);
});

test('sameOffer needs the company and half the role words', () => {
  const offer = { company: 'Exemple', role: 'Commercial terrain' };
  assert.equal(sameOffer(offer, { title: 'Commercial terrain - Exemple', h1: '', jobPosting: null, hosts: [] }), true);
  // Company in the JSON-LD or in a host, role word in the h1; accents and case ignored, a feminine ending allowed.
  assert.equal(sameOffer(offer, { title: 'Offre', h1: 'Commerciale', jobPosting: { title: null, org: 'EXEMPLE' }, hosts: [] }), true);
  assert.equal(sameOffer(offer, { title: 'Commercial H/F', h1: '', jobPosting: null, hosts: ['exemple.teamtailor.com'] }), true);
  assert.equal(sameOffer({ company: 'Société Exemple', role: 'Chargé de clientèle' },
    { title: 'Chargée de clientèle', h1: '', jobPosting: { title: null, org: 'SOCIETE EXEMPLE' }, hosts: [] }), true);
  // Another company, or no role word.
  assert.equal(sameOffer(offer, { title: 'Commercial terrain - Autre', h1: '', jobPosting: null, hosts: ['autre.fr'] }), false);
  assert.equal(sameOffer(offer, { title: 'Comptable - Exemple', h1: 'Comptable', jobPosting: { title: 'Comptable', org: 'Exemple' }, hosts: [] }), false);
  // A role word in the company host does not count; half the words is enough.
  assert.equal(sameOffer({ company: 'Exemple', role: 'Responsable commercial grands comptes' },
    { title: 'Responsable commercial - Exemple', h1: '', jobPosting: null, hosts: [] }), true);
  assert.equal(sameOffer({ company: 'Exemple', role: 'Responsable commercial grands comptes' },
    { title: 'Responsable - Exemple', h1: '', jobPosting: null, hosts: [] }), false);
  // The company must be a whole label of a host: a short name inside another name does not count.
  assert.equal(sameOffer({ company: 'Ex', role: 'Commercial terrain' }, { title: 'Commercial terrain', h1: '', jobPosting: null, hosts: ['exemple.fr'] }), false);
  assert.equal(sameOffer(offer, { title: 'Commercial terrain', h1: '', jobPosting: null, hosts: ['monexemple.fr', 'exemplesansfin.teamtailor.com'] }), false);
  assert.equal(sameOffer({ company: 'Société Exemple', role: 'Commercial terrain' }, { title: 'Commercial terrain', h1: '', jobPosting: null, hosts: ['societe-exemple.teamtailor.com:443'] }), true);
  // Nothing to compare: not the same posting.
  assert.equal(sameOffer({ company: '', role: 'Commercial' }, { title: 'Commercial', h1: '', jobPosting: null, hosts: [] }), false);
  assert.equal(sameOffer({ company: 'Exemple', role: '' }, { title: 'Exemple', h1: '', jobPosting: null, hosts: [] }), false);
  assert.equal(sameOffer({ company: 'Exemple', role: 'Commercial' }, {}), false);
});

// The posting's company, as the inspection knows it (the same-offer check uses it too).
const EX = { company: 'Exemple' };
const GENERIC = ADAPTERS[2];
/** The role normalizeFields gives one field. */
const roleOf = (label, { type = 'checkbox', required = true, company = 'Exemple', ...rest } = {}) =>
  normalizeFields(GENERIC, { fields: [{ label, type, required, ...rest }] }, { company })[0].role;
/** The preliminary step a one-box form stands for. */
const stepOf = (label, company = 'Exemple') => prealableOf({ form: { isForm: true, submitCount: 1, submitMark: '0', hasEmail: false, hasPassword: false, hasFile: false, fillable: 1, fields: [{ label, type: 'checkbox', required: true }] } }, { company });

test('isRecruitmentConsent keeps recruitment consent and refuses newsletters, partners and future offers', () => {
  for (const l of [
    "J'accepte qu'Exemple traite mes données personnelles dans le cadre de ce recrutement",
    "J'ai lu la politique de confidentialité d'Exemple pour ma candidature",
    'J’accepte le traitement de mes données pour ma candidature',
    'I consent to Exemple processing my application',
  ]) assert.equal(isRecruitmentConsent(l, EX), true, l);
  for (const l of [
    "J'accepte de recevoir la newsletter d'Exemple",
    "J'accepte qu'Exemple conserve mes données personnelles pour de futures opportunités",
    "J'accepte que mes données personnelles soient transmises aux partenaires d'Exemple",
    "J'accepte le partage de mes données personnelles avec des tiers",
    'Exemple peut vous proposer d’autres offres (traitement de vos données)',
    'Je consens à recevoir des offres d’emploi qui correspondent à mon profil',
    'I consent to third-party marketing',
    // The application is not named: data-processing wording alone, a site-wide notice or a cookie banner.
    "J'accepte le traitement de mes données personnelles",
    "J'ai lu la politique de confidentialité d'Exemple",
    'I consent',
    "J'accepte le dépôt de cookies et le traitement de mes données personnelles pour ma candidature",
    "Je consens à la mesure d'audience (politique de confidentialité)",
    'Ville',
    '',
  ]) assert.equal(isRecruitmentConsent(l, EX), false, l);
});

test('formSignature ignores order and changes with a new required field', () => {
  const fields = [
    { key: 'email', label: 'E-mail', type: 'email', required: true, role: 'email' },
    { key: 'dispo', label: 'Disponibilité', type: 'select', required: true, options: ['Immédiate', '1 mois'], role: 'autre' },
    { key: 'q:ville#3', label: 'Ville', type: 'text', required: false, role: 'autre' },
  ];
  const sig = formSignature(fields);
  assert.match(sig, /^[0-9a-f]{16}$/);
  assert.equal(formSignature([...fields].reverse()), sig);
  // The label is not part of it; a type, a required flag, an option or a new field is.
  assert.equal(formSignature(fields.map((f) => ({ ...f, label: `${f.label} !` }))), sig);
  assert.notEqual(formSignature([...fields, { key: 'q:permis#4', label: 'Permis', type: 'text', required: true, role: 'autre' }]), sig);
  assert.notEqual(formSignature(fields.map((f) => (f.key === 'q:ville#3' ? { ...f, required: true } : f))), sig);
  assert.notEqual(formSignature(fields.map((f) => (f.key === 'dispo' ? { ...f, options: ['Immédiate', '2 mois'] } : f))), sig);
});

test('normalizeFields gives keys and roles per adapter; pickAdapter fails closed', () => {
  const [teamtailor, flatchr, generic] = ADAPTERS;
  const form = {
    isForm: true, submit: 'Envoyer', submitCount: 1, marker: '',
    fields: [
      { label: 'Prénom *', type: 'text', required: true, name: 'prenom' },
      { label: 'Téléphone Requis', type: 'tel', required: true },
      { label: '', type: 'radio', required: true, options: ['Madame', 'Monsieur'], name: 'civ' },
      { label: 'Déposez votre CV', type: 'file', required: true, accept: '.pdf' },
      { label: "J'accepte de recevoir des offres d'emploi qui correspondent à mon profil", type: 'checkbox', required: false },
      { label: "J'accepte le traitement de mes données personnelles (obligatoire)", type: 'checkbox', required: true },
    ],
  };
  const g = normalizeFields(generic, form);
  assert.deepEqual(g.map((f) => f.key), ['prenom', 'q:telephone#2', 'civ', 'q:deposez votre cv#4', "q:j accepte de recevoir des offres d emploi qui correspondent a mon profil#5", 'q:j accepte le traitement de mes donnees personnelles#6']);
  assert.deepEqual(g.map((f) => f.role), ['prenom', 'telephone', 'civilite', 'cv', 'engagement', 'consentement']);
  assert.deepEqual(g.map((f) => f.label).slice(0, 3), ['Prénom', 'Téléphone', 'Madame / Monsieur']);
  assert.equal(g[5].label, "J'accepte le traitement de mes données personnelles");
  assert.equal(g[3].accept, '.pdf');
  assert.equal(normalizeFields(flatchr, form)[1].key, 'q:telephone');
  assert.equal(normalizeFields(teamtailor, form)[0].key, 'prenom');
  assert.equal(pickAdapter({ ats: 'Teamtailor', form }).name, 'Teamtailor');
  assert.equal(pickAdapter({ ats: null, form: { ...form, marker: 'job-application-form' } }).name, 'Teamtailor');
  assert.equal(pickAdapter({ ats: 'Flatchr', form }).name, 'Flatchr');
  assert.equal(pickAdapter({ ats: null, form }).name, 'générique');
  // Two submit buttons, a required field without label, or no <form>: no generic adapter.
  assert.equal(pickAdapter({ ats: null, form: { ...form, submitCount: 2 } }), null);
  assert.equal(pickAdapter({ ats: null, form: { ...form, isForm: false } }), null);
  assert.equal(pickAdapter({ ats: null, form: { ...form, fields: [...form.fields, { label: '', type: 'text', required: true }] } }), null);
  assert.equal(pickAdapter({ ats: null, form: null }), null);
  // Confirmation signs.
  assert.equal(teamtailor.confirmed({ url: 'https://exemple.teamtailor.com/jobs/1/applications/thank-you', text: '' }), true);
  assert.equal(teamtailor.confirmed({ url: 'https://exemple.teamtailor.com/jobs/1', text: 'Merci pour votre candidature !' }), true);
  assert.equal(flatchr.confirmed({ url: 'https://exemple.flatchr.io/merci', text: '' }), false);
  assert.equal(flatchr.confirmed({ url: 'https://x/', text: 'Votre candidature a bien été envoyée' }), true);
  assert.equal(generic.confirmed({ url: 'https://exemple.fr/candidature/success', text: '' }), true);
  assert.equal(generic.confirmed({ url: 'https://exemple.fr/offre', text: 'Veuillez corriger les erreurs' }), false);
  // A file field is a CV only when its label says so; a cover letter is a letter; anything else is autre.
  const files = normalizeFields(generic, { fields: [
    { label: 'Photo', type: 'file', required: false },
    { label: 'Fichiers supplémentaires', type: 'file', required: false },
    { label: 'Curriculum vitae *', type: 'file', required: true },
    { label: 'Lettre de motivation', type: 'file', required: false },
  ] });
  assert.deepEqual(files.map((f) => f.role), ['autre', 'autre', 'cv', 'lettre']);
  // Civility: English names, and « Mx » among the options. One form each: a form has one civility (round 4).
  const civ = [
    { label: '', type: 'radio', required: true, options: ['Madame', 'Monsieur', 'Mx'] },
    { label: 'Gender', type: 'select', required: true, options: ['Female', 'Male'] },
    { label: '', type: 'radio', required: true, options: ['A', 'B'], name: 'civility' },
    { label: '', type: 'radio', required: true, options: ['Oui', 'Non'] },
  ].map((f) => normalizeFields(generic, { fields: [f] })[0]);
  assert.deepEqual(civ.map((f) => f.role), ['civilite', 'civilite', 'civilite', 'autre']);
  assert.match('Envoyer ma candidature', teamtailor.submitText);
  assert.match('Postuler', flatchr.submitText);
  assert.doesNotMatch('Postuler maintenant', flatchr.submitText);
});

test('prealableOf needs a real form with one submit button and an application consent', () => {
  const step = (over) => ({ form: { isForm: true, submitCount: 1, submitMark: '0', hasEmail: false, hasPassword: false, hasFile: false, fillable: 1, fields: [], ...over } });
  const box = (label) => ({ label, type: 'checkbox', required: true });
  const consent = box("J'accepte le traitement de mes données personnelles pour ce recrutement *");
  assert.deepEqual(prealableOf(step({ fields: [consent] })), { kind: 'consentement', label: "J'accepte le traitement de mes données personnelles pour ce recrutement" });
  assert.equal(prealableOf(step({ fields: [{ label: 'Votre CV *', type: 'file', required: true }], hasFile: true })).kind, 'cv');
  // A loose box (a cookie banner outside any form), two submit buttons, or no submit button: not a step.
  assert.equal(prealableOf(step({ fields: [consent], isForm: false })), null);
  assert.equal(prealableOf(step({ fields: [consent], submitCount: 2 })), null);
  assert.equal(prealableOf(step({ fields: [consent], submitCount: 0, submitMark: null })), null);
  // The step stays strict: a bare privacy-policy box does not name the application.
  assert.equal(prealableOf(step({ fields: [box("J'accepte la politique de confidentialité *")] })).kind, 'autre');
  // A form-like cookie banner is not a consent step.
  assert.equal(prealableOf(step({ fields: [box("J'accepte les cookies (politique de confidentialité)")] })).kind, 'autre');
  assert.equal(prealableOf(null), null);
});

test('inside the application form, a personal-data box is consentement unless it also carries an engagement', () => {
  const box = (label) => ({ label, type: 'checkbox', required: true });
  const labels = [
    "J'accepte la politique de confidentialité *",
    "J'ai lu et j'accepte le traitement de mes données personnelles",
    "J'accepte la politique de confidentialité et de recevoir des offres par e-mail",
    "J'accepte que mon CV soit conservé dans le vivier pour de futures offres",
    'I have read the privacy policy',
    "J'accepte le traitement de mes données conformément au RGPD",
    "J'accepte les conditions générales d'utilisation et la politique de confidentialité",
    "J'accepte de recevoir des alertes emploi (données personnelles)",
    "J'accepte que mes données personnelles soient conservées pour d'autres offres",
    'J’accepte les cookies et la politique de confidentialité',
    'Je suis disponible le week-end',
  ];
  const roles = normalizeFields(GENERIC, { fields: labels.map(box) }, EX).map((f) => f.role);
  assert.deepEqual(roles, ['consentement', 'consentement', 'engagement', 'engagement', 'consentement', 'consentement',
    'engagement', 'engagement', 'engagement', 'autre', 'autre']);
  assert.equal(isFormConsent("J'accepte la politique de confidentialité"), true);
  assert.equal(isRecruitmentConsent("J'accepte la politique de confidentialité"), false); // the step stays strict
});

// Round 4. The consent rule is a positive definition: an acceptance, what is accepted (privacy policy, processing
// or use of the applicant's personal data, RGPD), optionally the purpose of this application and the employer of
// the posting, and nothing else.
const ACCEPTED = [
  ["J'accepte la politique de confidentialité", 'Exemple'],
  ["J'ai lu et j'accepte la politique de confidentialité d'Exemple", 'Exemple'],
  ["J'accepte la politique de confidentialité de Groupe Exemple", 'Groupe Exemple'],
  ["J'accepte la politique de confidentialité de Groupe Exemple", 'Exemple'],
  ["J'accepte le traitement de mes données personnelles dans le cadre de ma candidature", 'Exemple'],
  ['I have read and accept the privacy policy', 'Exemple'],
  ['I agree to the processing of my personal data for this application', 'Exemple'],
];

test('plain consent labels are consentement when required, autre when optional', () => {
  for (const [l, company] of ACCEPTED) {
    assert.equal(roleOf(l, { company }), 'consentement', `${l} (${company})`);
    assert.equal(roleOf(`${l} *`, { company }), 'consentement', `starred: ${l}`);
    assert.equal(roleOf(`Requis. ${l}.`, { company }), 'consentement', `Teamtailor mark: ${l}`);
    assert.equal(roleOf(l, { company, required: false }), 'autre', `optional: ${l}`);
    assert.equal(isFormConsent(l, { company }), true, l);
    assert.equal(isEngagement(l, { company }), false, l);
  }
  // Typographic apostrophes, a group whose single option carries the text, a legend above the option.
  assert.equal(roleOf('J’ai lu et j’accepte la politique de confidentialité d’Exemple'), 'consentement');
  assert.equal(roleOf('', { options: ["J'accepte la politique de confidentialité *"] }), 'consentement');
  assert.equal(roleOf('Protection des données', { options: ["J'accepte la politique de confidentialité d'Exemple"] }), 'consentement');
  assert.equal(roleOf('Confidentialité', { options: ["J'ai lu et j'accepte la politique de confidentialité"] }), 'consentement');
  assert.equal(roleOf('Privacy policy: I have read and accept the privacy policy'), 'consentement');
  // The same wordings the test pages use.
  assert.equal(roleOf("J'accepte qu'Exemple traite mes données personnelles dans le cadre de ce recrutement, selon sa politique de confidentialité. Requis"), 'consentement');
  assert.equal(roleOf("J'accepte le traitement de mes données personnelles par Exemple pour ce recrutement *"), 'consentement');
  assert.equal(roleOf("J'accepte le traitement de mes données personnelles (obligatoire)"), 'consentement');
  // Several boxes of one group are a question, never a consent.
  assert.equal(roleOf('Confidentialité', { options: ["J'accepte la politique de confidentialité", "J'accepte le traitement de mes données personnelles"] }), 'autre');
  assert.equal(roleOf("Oui, j'accepte la politique de confidentialité"), 'consentement');
  // A consent asked as a radio or a list is not a box the sender ticks.
  assert.equal(roleOf("J'accepte la politique de confidentialité", { type: 'radio', options: ['Oui', 'Non'] }), 'autre');
});

test('the employer of the posting is the only company a consent may name', () => {
  const policy = "J'ai lu et j'accepte la politique de confidentialité d'Exemple";
  // No company known: nothing is removed, and a label that names a company is not consent.
  for (const company of ['', null, undefined]) {
    assert.equal(normalizeFields(GENERIC, { fields: [{ label: policy, type: 'checkbox', required: true }] }, { company })[0].role, 'autre', `company ${company}`);
    assert.equal(isFormConsent(policy, { company }), false);
  }
  assert.equal(normalizeFields(GENERIC, { fields: [{ label: policy, type: 'checkbox', required: true }] })[0].role, 'autre');
  assert.equal(isFormConsent(policy), false);
  assert.equal(roleOf(policy, { company: 'Autre' }), 'autre');
  assert.notEqual(roleOf("J'accepte la politique de confidentialité de Groupe Exemple", { company: '' }), 'consentement');
  // Legal forms and « Groupe » around the name, on either side, in the label or in the tracker.
  for (const [label, company] of [
    ["J'accepte la politique de confidentialité d'Exemple SAS", 'Exemple'],
    ["J'accepte la politique de confidentialité de la société Exemple", 'Exemple'],
    ["J'accepte la politique de confidentialité d'Exemple", 'Exemple SAS'],
    ["J'accepte la politique de confidentialité d'EXEMPLE", 'Société Exemple'],
    ["J'accepte que le groupe Exemple traite mes données personnelles pour ma candidature", 'Exemple'],
    ["I have read Exemple's privacy policy", 'Exemple Ltd'],
    ["J'accepte la politique de confidentialité d'Exemple-Conseil", 'Exemple Conseil'],
  ]) assert.equal(roleOf(label, { company }), 'consentement', `${label} (${company})`);
  assert.equal(roleOf("J'accepte que l'entreprise Exemple traite mes données personnelles"), 'consentement');
  // The employer is known by its name only: « mon employeur », « votre entreprise », « the company » name nobody.
  for (const l of ["J'accepte que mes données personnelles soient traitées par mon employeur", "J'accepte que mes données personnelles soient traitées par votre entreprise",
    'I agree to the processing of my personal data by the company', 'I agree to the processing of my personal data by my employer']) assert.equal(roleOf(l), 'autre', l);
  // The name is a whole word of the label: a longer name is another company.
  assert.equal(roleOf("J'accepte la politique de confidentialité d'Exemple Partenaires", { company: 'Exemple' }), 'engagement');
  assert.equal(roleOf("J'accepte la politique de confidentialité d'Exemplaire", { company: 'Exemple' }), 'autre');
  assert.equal(roleOf("J'accepte la politique de confidentialité d'Exemple et de Autre", { company: 'Exemple' }), 'autre');
  // F4: « Groupe Exemple » is the employer, not a sharing with a group.
  assert.equal(isEngagement("J'accepte la politique de confidentialité de Groupe Exemple", { company: 'Exemple' }), false);
  assert.equal(isEngagement("J'accepte que mes données personnelles soient partagées avec les sociétés du groupe Exemple", { company: 'Exemple' }), true);
  // A company whose name reads as a commitment is never removed from a label.
  assert.equal(roleOf("J'accepte la politique de confidentialité et la newsletter", { company: 'Newsletter' }), 'engagement');
  assert.equal(roleOf("J'accepte la politique de confidentialité et nos partenaires", { company: 'Partenaires' }), 'engagement');
  // A common noun after a plural or possessive determiner is not the company's name.
  assert.equal(roleOf("J'accepte la politique de confidentialité et les opportunités", { company: 'Opportunités' }), 'autre');
  assert.equal(roleOf("J'accepte la politique de confidentialité d'Opportunités", { company: 'Opportunités' }), 'consentement');
});

// F1: required boxes that carry another commitment. None is in the engagement wording: they are autre.
const OTHER_COMMITMENTS = [
  "J'accepte que Exemple utilise mes données personnelles pour me proposer des postes similaires",
  'I consent to Exemple using my personal data to match me with similar roles',
  'I agree to the processing of my personal data for this and similar positions',
  "J'accepte d'être informé(e) des prochaines opportunités (politique de confidentialité)",
  "J'accepte que mon profil soit diffusé aux clients d'Exemple (données personnelles)",
  "J'accepte que mes données personnelles soient communiquées aux recruteurs de nos clients",
  "J'autorise Exemple à utiliser mes données personnelles pour des études statistiques",
  "J'accepte que mes données personnelles soient utilisées pour des enquêtes de satisfaction",
  "J'accepte que mes données personnelles soient transmises à un cabinet de recrutement",
  'I consent to receiving SMS updates about my application (privacy policy)',
];
// R1, R2 (round 3): labels the engagement wording covers.
const COMMITMENTS = [
  "J'accepte le traitement de mes données personnelles et la création d'un compte candidat",
  'I consent to Exemple keeping my application for 24 months',
  "J'accepte que mes données personnelles soient partagées avec les sociétés du groupe Exemple",
  "J'accepte que mes données personnelles soient conservées pendant 2 ans afin d'être recontacté(e)",
  'I consent to my profile being visible to other recruiters',
  "J'accepte d'être contacté(e) par téléphone par Exemple (politique de confidentialité)",
  "J'accepte que mes données personnelles soient transférées hors de l'Union européenne",
  "J'accepte la politique de confidentialité et de rejoindre la communauté Exemple",
  'I consent to my application data being shared with Exemple affiliates for this application',
  "J'accepte la conservation de mes données pour le traitement de ma candidature",
];

test('a label that commits to more than this application is never consent, in both rules', () => {
  for (const [labels, role] of [[OTHER_COMMITMENTS, 'autre'], [COMMITMENTS, 'engagement']]) {
    for (const l of labels) {
      for (const company of ['Exemple', 'Groupe Exemple', '']) {
        assert.equal(isRecruitmentConsent(l, { company }), false, `step: ${l}`);
        assert.equal(isFormConsent(l, { company }), false, `form: ${l}`);
        assert.notEqual(roleOf(l, { company }), 'consentement', `role (${company}): ${l}`);
        // A consent-first page worded so is no consent step.
        assert.notEqual(stepOf(l, company).kind, 'consentement', `prealable: ${l}`);
      }
      assert.equal(roleOf(l), role, `role: ${l}`);
      assert.equal(roleOf(l, { required: false }), role, `optional: ${l}`);
    }
  }
  // More second purposes, recipients and durations, each beside a plain consent.
  const plain = "J'accepte le traitement de mes données personnelles par Exemple dans le cadre de ma candidature";
  assert.equal(roleOf(plain), 'consentement');
  for (const more of [
    'et pour toute autre candidature', 'et leur transmission à ses clients', 'sans limitation de durée', 'et à des fins statistiques',
    "et l'amélioration de ses services", 'et par ses sous-traitants', 'et pour les prochains recrutements', 'pendant la durée légale',
    'et accepte de passer un test en ligne', "et certifie l'exactitude des informations", 'et son règlement intérieur',
    'ainsi que pour un autre poste', 'et de mes données de santé', "et je n'accepte pas", 'for this application and any other vacancy',
  ]) {
    assert.notEqual(roleOf(`${plain} ${more}`), 'consentement', more);
    assert.equal(isRecruitmentConsent(`${plain} ${more}`, EX), false, more);
  }
  // A negation, a question, a bare heading, a bare acceptance, another kind of confidentiality: not consent.
  for (const l of ["Je n'accepte pas la politique de confidentialité", 'I do not accept the privacy policy', 'Politique de confidentialité',
    'RGPD', "J'accepte", 'I agree', "J'accepte les conditions", "Acceptez-vous la politique de confidentialité ?",
    "J'accepte la politique de confidentialité de Autre SAS", "J'accepte la politique de cookies", "J'accepte la confidentialité",
    "J'accepte l'accord de confidentialité", "J'ai lu la note d'information", 'Protection des données', 'I accept data protection',
    "J'ai lu la politique de confidentialité et j'accepte la confidentialité", "J'accepte la politique de confidentialité si ma candidature n'est pas retenue"]) {
    assert.notEqual(roleOf(l), 'consentement', l);
  }
});

test('the preliminary step needs the same positive consent and the application named', () => {
  assert.equal(isRecruitmentConsent("J'accepte le traitement de mes données personnelles par Exemple pour ce recrutement", EX), true);
  assert.equal(isRecruitmentConsent("J'accepte le traitement de mes données personnelles par Exemple", EX), false);
  // The company is not known: a label that names one is not consent.
  assert.equal(isRecruitmentConsent("J'accepte le traitement de mes données personnelles par Exemple pour ce recrutement"), false);
  assert.equal(isRecruitmentConsent("J'accepte le traitement de mes données personnelles pour ce recrutement"), true);
  for (const l of [
    "J'accepte le traitement de mes données personnelles dans le cadre de ma candidature",
    'I agree to the processing of my personal data for this application',
    'I have read and accept the privacy policy for this position',
    "En soumettant ma candidature, j'accepte la politique de confidentialité d'Exemple",
  ]) {
    assert.equal(isRecruitmentConsent(l, EX), true, l);
    assert.deepEqual(stepOf(l), { kind: 'consentement', label: l });
  }
  for (const l of ["J'accepte la politique de confidentialité", "J'ai lu et j'accepte la politique de confidentialité d'Exemple", 'I have read and accept the privacy policy']) {
    assert.equal(isRecruitmentConsent(l, EX), false, l);
    assert.equal(stepOf(l).kind, 'autre', l);
  }
  // prealableOf and prealableField pick the same box, with the company.
  const step = { form: { isForm: true, submitCount: 1, submitMark: '0', hasEmail: false, hasPassword: false, hasFile: false, fillable: 1,
    fields: [{ label: "J'accepte le traitement de mes données personnelles par Exemple pour ce recrutement *", type: 'checkbox', required: true, mark: '0.0' }] } };
  assert.equal(prealableOf(step, EX).kind, 'consentement');
  assert.equal(prealableField(step, 'consentement', EX).mark, '0.0');
  assert.equal(prealableOf(step).kind, 'autre');
  assert.equal(prealableField(step, 'consentement'), null);
  assert.equal(prealableField(step, 'consentement', { company: 'Autre' }), null);
});

test('a box label is judged in full: a commitment at the end of a long clause, and a label that reaches the cap', () => {
  // F2: plain consent for 500 characters, then a commitment.
  const clause = "J'accepte la politique de confidentialité d'Exemple et le traitement de mes données personnelles par Exemple dans le cadre de ma candidature, conformément au RGPD. ";
  let plain = '';
  while (plain.length < 570) plain += clause;
  plain = plain.trim().replace(/\.$/, '');
  assert.ok(plain.length >= 500, String(plain.length));
  assert.equal(roleOf(plain), 'consentement');
  assert.equal(isRecruitmentConsent(plain, EX), true);
  const long = `${plain} et de recevoir nos offres`;
  assert.ok(long.length >= 600 && long.length < 700, String(long.length));
  assert.equal(roleOf(long), 'engagement');
  assert.equal(isFormConsent(long, EX), false);
  assert.equal(isRecruitmentConsent(long, EX), false);
  assert.notEqual(stepOf(long).kind, 'consentement');
  assert.equal(roleOf(`${plain} et de participer à nos enquêtes`), 'autre');
  // Rule 1: a label that reaches the reading cap was cut, so it gets no role.
  assert.equal(BOX_LABEL_CAP, 2000);
  let huge = '';
  while (huge.length < BOX_LABEL_CAP + 300) huge += clause;
  const under = huge.slice(0, huge.lastIndexOf('. ', BOX_LABEL_CAP - 2) + 1);
  assert.ok(under.length < BOX_LABEL_CAP && under.length > BOX_LABEL_CAP - clause.length, String(under.length));
  assert.equal(roleOf(under), 'consentement');
  for (const l of [huge.slice(0, BOX_LABEL_CAP), huge]) {
    assert.equal(roleOf(l), 'autre', `length ${l.length}`);
    assert.equal(roleOf('', { options: [l] }), 'autre');
    assert.equal(stepOf(l).kind, 'autre');
  }
  // An engagement that reaches the cap is autre too: nothing is known of what follows.
  assert.equal(roleOf(`J'accepte de recevoir la newsletter. ${huge}`.slice(0, BOX_LABEL_CAP)), 'autre');
  // Other fields keep the shorter cap. An identity or civility role depends on the whole label: none when it was cut,
  // even when what is left reads as the candidate's field (the parenthesis closes on the last character read).
  assert.equal(LABEL_CAP, 160);
  assert.equal(roleOf('Nom', { type: 'text' }), 'nom');
  const cut = `Nom (${'x'.repeat(LABEL_CAP - 6)})`;
  assert.equal(cut.length, LABEL_CAP);
  assert.equal(roleOf(cut, { type: 'text' }), 'autre');
  assert.equal(roleOf(`Nom (${'x'.repeat(LABEL_CAP - 7)})`, { type: 'text' }), 'nom'); // one character shorter: read whole
  assert.equal(roleOf(`Civilité (${'x'.repeat(LABEL_CAP - 11)})`, { type: 'select', options: ['Madame', 'Monsieur'] }), 'autre');
  // A file field is a CV when its label says so, as before.
  assert.equal(roleOf(`CV ${'x'.repeat(LABEL_CAP)}`.slice(0, LABEL_CAP), { type: 'file' }), 'cv');
});

test('a personal-data box is consentement only when required; the round 2 labels keep their role', () => {
  assert.equal(roleOf("J'accepte la politique de confidentialité", { required: false }), 'autre');
  assert.equal(roleOf("J'accepte le traitement de mes données personnelles pour ma candidature", { required: false }), 'autre');
  assert.equal(roleOf("J'accepte la politique de confidentialité"), 'consentement');
  assert.equal(roleOf("J'ai lu et j'accepte le traitement de mes données personnelles"), 'consentement');
  assert.equal(roleOf("J'accepte la politique de confidentialité et de recevoir des offres par e-mail"), 'engagement');
  assert.equal(roleOf("J'accepte que mon CV soit conservé dans le vivier pour de futures offres"), 'engagement');
  // An optional engagement is still an engagement (never ticked).
  assert.equal(roleOf("J'accepte de recevoir la newsletter", { required: false }), 'engagement');
});

// Round 4, rule 5. An identity role only when the label, without its star and its parentheses, is the candidate's
// field, or (a field without a label of its own) when the name or autocomplete attribute says so.
const text = (label, over = {}) => roleOf(label, { type: 'text', ...over });

test('identity roles: the labels that are the candidate\'s own field', () => {
  for (const [role, type, labels] of [
    ['prenom', 'text', ['Prénom', 'Prénom *', 'Prénom Requis', 'Votre prénom', 'Prénom(s)', 'Prénom :', 'First name', 'First name *', 'Given name', 'Your first name', 'PRÉNOM']],
    ['nom', 'text', ['Nom', 'Nom *', 'Nom de famille', "Nom d'usage", 'Nom d’usage', 'Votre nom', 'Nom * :', 'Last name', 'Surname', 'Family name',
      "Nom (tel qu'il figure sur votre diplôme)", 'Nom (en majuscules)']],
    ['email', 'email', ['E-mail', 'E-mail*', 'Email', 'Adresse e-mail', 'Adresse e-mail *', 'Email personnel', 'Adresse e-mail personnelle', 'Courriel', 'Adresse mail',
      'Mail * :', 'Votre adresse e-mail', 'Email address', 'E-mail address', 'Your email',
      'Votre adresse e-mail (nous ne la partagerons pas avec un tiers)', 'E-mail (identifiant de votre espace candidat)']],
    ['telephone', 'tel', ['Téléphone', 'Téléphone*', 'Numéro de téléphone', 'Numéro de téléphone *', 'Mobile', 'Téléphone portable', 'Portable', 'Tél.', 'N° de téléphone',
      'Numéro de portable', 'Votre téléphone', 'Phone', 'Phone number', 'Phone number*', 'Mobile phone', 'Mobile number', 'Telephone',
      'Numéro de téléphone (poste fixe ou mobile)', 'Téléphone (de préférence mobile)']],
  ]) {
    for (const l of labels) {
      assert.equal(roleOf(l, { type }), role, l);
      // A plain text input with the same label, as form builders often render it.
      assert.equal(text(l), role, `text: ${l}`);
    }
  }
});

test('identity roles: a name, e-mail or phone of someone or something else is autre', () => {
  // F3, and the families of round 3.
  for (const [l, type = 'text'] of [
    ['Nom de votre conseiller Pôle emploi'], ["Nom de votre agence d'intérim"], ['E-mail de votre tuteur', 'email'],
    ["Nom de l'entreprise"], ['Nom de votre société'], ['Nom de votre employeur actuel'], ['Company name'],
    ["Nom de l'école"], ["Nom de l'établissement"], ['Intitulé de la formation'], ['Nom du diplôme'],
    ['Nom du poste'], ['Job title'], ['Nom du référent'], ['E-mail du référent', 'email'], ['Prénom du parrain'],
    ['Nom de la personne (cooptation)'], ["Nom d'utilisateur"], ['Username'], ["Téléphone du contact d'urgence", 'tel'],
    ['Nom de votre manager'], ['Nom du responsable hiérarchique'], ['Téléphone du manager', 'tel'], ['Nom du parrain'],
    // Wordings no list of « other things » would name.
    ['Nom de votre médecin traitant'], ['Prénom de votre enfant'], ['E-mail de la personne à prévenir', 'email'], ['Téléphone de votre conjoint', 'tel'],
    ["Nom de la mutuelle"], ['Nom du recruteur rencontré'], ["Name of your current employer"], ["Referee's email", 'email'], ["Manager's phone number", 'tel'],
    ['Nom de jeune fille'], ['Nom de naissance'], ['Nom de la rue'], ['Nom du projet'], ['Mail de secours', 'email'], ['Second prénom'],
    // A parenthesis that says whose it is belongs to the label.
    ['Nom (du représentant légal)'], ['E-mail (de votre tuteur)', 'email'], ['Téléphone (d\'un proche)', 'tel'], ['Phone (of your referee)', 'tel'],
    ["Nom (de l'entreprise)"], ["E-mail (de l'employeur)", 'email'], ["Téléphone (d'urgence)", 'tel'], ['Nom (de la société)'], ['Nom (des parents)'],
    // A full name is neither the first name nor the last name.
    ['Nom complet'], ['Nom et prénom'], ['Prénom et nom'], ['Full name'], ['Name'], ['Your name'],
    // Not the candidate's personal e-mail or mobile.
    ['E-mail professionnel', 'email'], ['Téléphone fixe', 'tel'], ['Téléphone professionnel', 'tel'], ['Fax', 'tel'],
    ['Confirmez votre e-mail', 'email'], ['Ville'], ['Adresse'], ['LinkedIn'],
  ]) {
    assert.equal(roleOf(l, { type }), 'autre', l);
    assert.equal(text(l), 'autre', `text: ${l}`);
  }
  // The label decides even when the attributes look like the candidate's (a copied input keeps its name).
  assert.equal(text('Nom de votre conseiller Pôle emploi', { name: 'nom' }), 'autre');
  assert.equal(roleOf('E-mail de votre tuteur', { type: 'email', name: 'email', autocomplete: 'email' }), 'autre');
  assert.equal(text('Prénom du parrain', { name: 'candidate[first_name]', autocomplete: 'given-name' }), 'autre');
  // The input type alone gives no role.
  assert.equal(roleOf('Contact', { type: 'email' }), 'autre');
  assert.equal(roleOf('', { type: 'email' }), 'autre');
  assert.equal(roleOf('', { type: 'tel', name: 'champ_12' }), 'autre');
  // Label and attributes that disagree: no role.
  assert.equal(text('Prénom', { name: 'candidate[last_name]' }), 'autre');
  assert.equal(text('Nom', { autocomplete: 'given-name' }), 'autre');
  assert.equal(text('Nom', { name: 'name' }), 'autre'); // a full-name input
  assert.equal(text('Nom', { autocomplete: 'name' }), 'autre');
  assert.equal(roleOf('Nom', { type: 'email' }), 'autre');
  assert.equal(roleOf('E-mail', { type: 'tel' }), 'autre');
  assert.equal(roleOf('Prénom', { type: 'textarea' }), 'autre');
  assert.equal(roleOf('Téléphone', { type: 'number' }), 'autre');
});

test('identity roles: the name or autocomplete attribute of a field without a label of its own', () => {
  for (const [role, type, over] of [
    ['prenom', 'text', { name: 'candidate[first_name]' }], ['nom', 'text', { name: 'candidate[last_name]' }],
    ['email', 'email', { name: 'candidate[email]' }], ['telephone', 'tel', { name: 'candidate[phone]' }],
    ['email', 'email', { name: 'candidate.email' }], ['telephone', 'tel', { name: 'phone' }],
    ['prenom', 'text', { name: 'firstName' }], ['nom', 'text', { name: 'last-name' }], ['prenom', 'text', { name: 'first_name' }],
    ['email', 'text', { name: 'adresse-e-mail' }], ['telephone', 'text', { name: 'telephone' }],
    ['prenom', 'text', { autocomplete: 'given-name' }], ['nom', 'text', { autocomplete: 'family-name' }],
    ['email', 'email', { autocomplete: 'email' }], ['telephone', 'tel', { autocomplete: 'tel' }],
    ['telephone', 'tel', { autocomplete: 'section-candidat mobile tel' }],
    ['prenom', 'text', { name: 'champ_1', autocomplete: 'given-name' }],
  ]) {
    assert.equal(roleOf('', { type, ...over }), role, JSON.stringify(over));
    // The reader falls back to the name when the input has no label: that echo is not a label of its own.
    if (over.name) assert.equal(roleOf(over.name, { type, ...over }), role, `echo ${over.name}`);
  }
  for (const over of [
    { name: 'company_name' }, { name: 'referent[email]' }, { name: 'emergency_contact[phone]' }, { name: 'tutor_email' }, { name: 'tuteur.email' },
    { name: 'company[name]' }, { name: 'name' }, { name: 'nom-complet' }, { name: 'username' }, { name: 'email2' }, { name: 'candidate[referrer][first_name]' },
    { autocomplete: 'name' }, { autocomplete: 'username' }, { autocomplete: 'organization' }, { autocomplete: 'work email' }, { autocomplete: 'off' },
    { name: 'candidate[first_name]', autocomplete: 'family-name' },
  ]) {
    for (const type of ['text', 'email', 'tel']) assert.equal(roleOf('', { type, ...over }), 'autre', `${type} ${JSON.stringify(over)}`);
  }
});

test('identity roles: two fields of one role in a form are not both the candidate\'s', () => {
  const roles = (fields) => normalizeFields(GENERIC, { fields: fields.map(([label, type = 'text', name]) => ({ label, type, required: true, ...(name ? { name } : {}) })) }, EX).map((f) => f.role);
  // « Vos coordonnées » then « Personne à prévenir »: the labels alone do not say whose the second set is.
  assert.deepEqual(roles([['Prénom'], ['Nom'], ['E-mail', 'email'], ['Téléphone', 'tel'], ['Nom'], ['Téléphone', 'tel']]),
    ['prenom', 'autre', 'email', 'autre', 'autre', 'autre']);
  assert.deepEqual(roles([['E-mail', 'email'], ['Adresse e-mail', 'email']]), ['autre', 'autre']);
  // One field of each role keeps it; a confirmation or another person's field does not count.
  assert.deepEqual(roles([['Prénom'], ['Nom'], ['E-mail', 'email'], ['Confirmez votre e-mail', 'email'], ['Téléphone', 'tel'], ['Nom du référent'], ['Téléphone fixe', 'tel']]),
    ['prenom', 'nom', 'email', 'autre', 'telephone', 'autre', 'autre']);
});

test('civility: the candidate\'s own, by its label, its options or its name', () => {
  const civ = (label, over = {}) => roleOf(label, { type: 'radio', ...over });
  assert.equal(civ('', { options: ['Madame', 'Monsieur', 'Mx'] }), 'civilite');
  assert.equal(civ('Civilité *', { options: ['Madame', 'Monsieur'] }), 'civilite');
  assert.equal(civ('Vous êtes', { options: ['Madame', 'Monsieur'] }), 'civilite');
  assert.equal(civ('Titre *', { type: 'select', options: ['Madame', 'Monsieur'] }), 'civilite');
  assert.equal(civ('Titre', { type: 'select', options: ['Directeur', 'Responsable'] }), 'autre');
  assert.equal(civ('Gender', { type: 'select', options: ['Female', 'Male'] }), 'civilite');
  assert.equal(civ('', { options: ['A', 'B'], name: 'civility' }), 'civilite');
  assert.equal(civ('', { options: ['A', 'B'], name: 'candidate[gender]' }), 'civilite');
  assert.equal(civ('', { options: ['Oui', 'Non'] }), 'autre');
  // Someone else's civility is not the candidate's.
  assert.equal(civ('Civilité de votre conjoint', { options: ['Madame', 'Monsieur'] }), 'autre');
  assert.equal(civ('Civilité du référent', { options: ['Madame', 'Monsieur'], name: 'civilite' }), 'autre');
  assert.equal(civ('', { options: ['Madame', 'Monsieur'], name: 'referent[civilite]' }), 'autre');
});
