// The pure rules of the sender (extensions/agents/lib/envoi/): network requests, excluded sites, the verdict of an
// inspection, the same-posting check, recruitment consent and the form signature. No browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  requestRule, excludedSite, isAllowedUrl, verdictOf, sameOffer, atsOf, UPLOAD_HOSTS,
} from '../lib/envoi/policy.mjs';
import { isRecruitmentConsent, isFormConsent, formSignature, normalizeFields } from '../lib/envoi/fields.mjs';
import { prealableOf } from '../lib/envoi/page-read.mjs';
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

test('isRecruitmentConsent keeps recruitment consent and refuses newsletters, partners and future offers', () => {
  for (const l of [
    "J'accepte qu'Exemple traite mes données personnelles dans le cadre de ce recrutement",
    "J'ai lu la politique de confidentialité d'Exemple pour ma candidature",
    'J’accepte le traitement de mes données pour ma candidature',
    'I consent to Exemple processing my application',
  ]) assert.equal(isRecruitmentConsent(l), true, l);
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
  ]) assert.equal(isRecruitmentConsent(l), false, l);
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
  // Civility: English names, and « Mx » among the options.
  const civ = normalizeFields(generic, { fields: [
    { label: '', type: 'radio', required: true, options: ['Madame', 'Monsieur', 'Mx'] },
    { label: 'Gender', type: 'select', required: true, options: ['Female', 'Male'] },
    { label: '', type: 'radio', required: true, options: ['A', 'B'], name: 'civility' },
    { label: '', type: 'radio', required: true, options: ['Oui', 'Non'] },
  ] });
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
  const [, , generic] = ADAPTERS;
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
  const roles = normalizeFields(generic, { fields: labels.map(box) }).map((f) => f.role);
  assert.deepEqual(roles, ['consentement', 'consentement', 'engagement', 'engagement', 'consentement', 'consentement',
    'engagement', 'engagement', 'engagement', 'autre', 'autre']);
  assert.equal(isFormConsent("J'accepte la politique de confidentialité"), true);
  assert.equal(isRecruitmentConsent("J'accepte la politique de confidentialité"), false); // the step stays strict
});

// R1, R2: labels that commit the candidate to more than this application.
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
  const [, , generic] = ADAPTERS;
  for (const l of COMMITMENTS) {
    assert.equal(isRecruitmentConsent(l), false, `step: ${l}`);
    assert.equal(isFormConsent(l), false, `form: ${l}`);
    const [f] = normalizeFields(generic, { fields: [{ label: l, type: 'checkbox', required: true }] });
    assert.equal(f.role, 'engagement', `role: ${l}`);
    // A consent-first page worded so is no consent step.
    const step = { form: { isForm: true, submitCount: 1, submitMark: '0', hasEmail: false, hasPassword: false, hasFile: false, fillable: 1, fields: [{ label: l, type: 'checkbox', required: true }] } };
    assert.notEqual(prealableOf(step).kind, 'consentement', `prealable: ${l}`);
  }
  // The step rule needs a word about the application itself.
  assert.equal(isRecruitmentConsent("J'accepte le traitement de mes données personnelles par Exemple pour ce recrutement"), true);
  assert.equal(isRecruitmentConsent("J'accepte le traitement de mes données personnelles par Exemple"), false);
});

test('a personal-data box is consentement only when required; the round 2 labels keep their role', () => {
  const [, , generic] = ADAPTERS;
  const role = (label, required) => normalizeFields(generic, { fields: [{ label, type: 'checkbox', required }] })[0].role;
  assert.equal(role("J'accepte la politique de confidentialité", false), 'autre');
  assert.equal(role("J'accepte le traitement de mes données personnelles pour ma candidature", false), 'autre');
  assert.equal(role("J'accepte la politique de confidentialité", true), 'consentement');
  assert.equal(role("J'ai lu et j'accepte le traitement de mes données personnelles", true), 'consentement');
  assert.equal(role("J'accepte la politique de confidentialité et de recevoir des offres par e-mail", true), 'engagement');
  assert.equal(role("J'accepte que mon CV soit conservé dans le vivier pour de futures offres", true), 'engagement');
  // An optional engagement is still an engagement (never ticked).
  assert.equal(role("J'accepte de recevoir la newsletter", false), 'engagement');
});

test('identity roles only for the candidate: a name, e-mail or phone of something else is autre', () => {
  const [, , generic] = ADAPTERS;
  const roles = (fields) => normalizeFields(generic, { fields: fields.map(([label, type = 'text', name]) => ({ label, type, required: true, ...(name ? { name } : {}) })) }).map((f) => f.role);
  assert.deepEqual(roles([
    ["Nom de l'entreprise"], ['Nom de votre société'], ['Nom de votre employeur actuel'], ['Company name'],
    ["Nom de l'école"], ["Nom de l'établissement"], ['Intitulé de la formation'], ['Nom du diplôme'],
    ['Nom du poste'], ['Job title'], ['Nom du référent'], ['E-mail du référent', 'email'], ['Prénom du parrain'],
    ['Nom de la personne (cooptation)'], ["Nom d'utilisateur"], ['Username'], ["Téléphone du contact d'urgence", 'tel'],
    ['Nom de votre manager'], ['Nom du responsable hiérarchique'],
    ['', 'text', 'company_name'],
  ]), Array(20).fill('autre'));
  assert.deepEqual(roles([
    ['Prénom'], ['Nom'], ['Nom de famille'], ['E-mail', 'email'], ['Téléphone portable', 'tel'], ['First name'], ['Last name'],
    ['', 'text', 'candidate[first_name]'], ['', 'text', 'candidate[last_name]'],
  ]), ['prenom', 'nom', 'nom', 'email', 'telephone', 'prenom', 'nom', 'prenom', 'nom']);
});
