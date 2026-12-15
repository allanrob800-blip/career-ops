// The closed list of sources of a form field and the check of the mapping file (extensions/agents/lib/envoi/
// sources.mjs and mapping.mjs). Pure: fixture roots on disk, no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadSources, salaryOption, noticeOption, sameChoice, sourcesSummary, KIT_SOURCE_KEYS,
} from '../lib/envoi/sources.mjs';
import { readMapping, checkMapping } from '../lib/envoi/mapping.mjs';
import { RAISONS } from '../lib/envois.mjs';

const PROFILE = `candidate:
  full_name: "Camille Test"
  email: "camille@example.com"
  phone: "06 12 34 56 78"
  location: "Lyon"
  linkedin: "linkedin.com/in/camille-test"
  years_of_experience: 8
cover_letter:
  notice_period_days: 30
form_kit:
  civilite: "Madame"
  agent_public: "Non"
  driving_licence: "Permis B"
  salary_digits: "42000"
  salary_sentence: "Autour de 42 k€ brut annuel."
`;

function dossier(over = {}) {
  return {
    state: 'pret', prepared_at: '2026-12-15T07:00:00Z', report_num: 7,
    cv: { pdf: 'output/007-exemple-cv.pdf', html: 'output/007-exemple-cv.html' },
    letter: { state: 'a_completer', why: null, why_at: null, pdf: null },
    message: 'Bonjour, voici ma candidature.',
    answers: [{ q: 'Disponibilité ?', a: 'Sous un mois.' }, { q: 'Autre ?', a: '  ' }],
    source_choice: 'Site de l’entreprise',
    strategy: 'output/007-exemple-strategie.json', check: { ok: true, reasons: [] }, retouches: [],
    ...over,
  };
}

function withRoot(over, fn) {
  const root = mkdtempSync(join(tmpdir(), 'sources-'));
  try {
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'config'));
    mkdirSync(join(root, 'output'));
    writeFileSync(join(root, 'config', 'profile.yml'), PROFILE);
    writeFileSync(join(root, 'output', '007-exemple-cv.pdf'), '%PDF-1.4 cv');
    writeFileSync(join(root, 'output', '007-exemple-lettre.pdf'), '%PDF-1.4 lettre');
    writeFileSync(join(root, 'data', 'dossiers.json'), JSON.stringify({ schema: 1, dossiers: { 7: dossier(over) } }));
    writeFileSync(join(root, 'data', 'cap-offres.json'), JSON.stringify({
      schema: 1, items: { 7: { first_seen_at: '2026-12-01T10:00:00.000Z', tri: { famille: 'F', metier: 'M', commune: 'Bourg-Exemple', terrain_region: 'non', verdict: 'garde', raison: null, at: '2026-12-01T10:05:00.000Z', par_candidat: null }, doublon_de: null, verifiee_at: null } },
    }));
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// ---- salaryOption / noticeOption / sameChoice ----

const SALARY = ['Inférieur à 15 000€', '15 000€ - 30 000€', '30 000€ - 35 000€', '35 000€ - 40 000€', '40 000€ - 45 000€', 'Supérieur à 45 000€'];

test('salaryOption needs exactly one range', () => {
  assert.equal(salaryOption(SALARY, '32000'), '30 000€ - 35 000€');
  assert.equal(salaryOption(SALARY, 32000), '30 000€ - 35 000€');
  assert.equal(salaryOption(SALARY, '40000'), null, '40 000 is on the border of two ranges');
  assert.equal(salaryOption(SALARY, '35000'), null);
  assert.equal(salaryOption(SALARY, '12000'), 'Inférieur à 15 000€');
  assert.equal(salaryOption(SALARY, '60000'), 'Supérieur à 45 000€');
  assert.equal(salaryOption(SALARY, ''), null);
  assert.equal(salaryOption(SALARY, 'selon le poste'), null);
  assert.equal(salaryOption(SALARY, null), null);
  // non-breaking spaces, dots, k, "moins de", "plus de", signs, a single number
  assert.equal(salaryOption(['Moins de 30 000 €', '30.000 € à 50.000 €', 'Plus de 50 000'], '42000'), '30.000 € à 50.000 €');
  assert.equal(salaryOption(['< 30k', '30k - 50k', '> 50k'], '20000'), '< 30k');
  assert.equal(salaryOption(['30 - 50 k€', '50 k€ +'], '55000'), '50 k€ +');
  assert.equal(salaryOption(['42 000 €', '50 000 €'], '42000'), '42 000 €');
  assert.equal(salaryOption(['Je ne souhaite pas répondre'], '42000'), null);
  assert.equal(salaryOption([], '42000'), null);
  assert.equal(salaryOption(undefined, '42000'), null);
});

test('noticeOption matches one option or none', () => {
  const opts = ['Immédiate', '15 jours', '1 mois', '2 mois', '3 mois', '+ 3 mois'];
  assert.equal(noticeOption(opts, '1 mois'), '1 mois');
  assert.equal(noticeOption(opts, '30 jours'), '1 mois');
  assert.equal(noticeOption(opts, 'immédiatement'), 'Immédiate');
  assert.equal(noticeOption(opts, 'disponible'), 'Immédiate');
  assert.equal(noticeOption(opts, '6 semaines'), null);
  assert.equal(noticeOption(opts, '2 semaines'), null);
  assert.equal(noticeOption(opts, '90 jours'), '3 mois');
  assert.equal(noticeOption(opts, '4 mois'), '+ 3 mois');
  assert.equal(noticeOption(opts, '3 mois'), '3 mois', '"+ 3 mois" is for more than 90 days only');
  assert.equal(noticeOption(['1 mois', '+ 3 mois'], '3 mois'), null);
  assert.equal(noticeOption(['1 mois', '30 jours'], '1 mois'), null, 'two options match');
  assert.equal(noticeOption(opts, ''), null);
  assert.equal(noticeOption(opts, 'à négocier'), null);
  assert.equal(noticeOption(undefined, '1 mois'), null);
});

test('sameChoice folds case, accents, punctuation and spaces', () => {
  assert.equal(sameChoice('Madame', 'madame'), true);
  assert.equal(sameChoice('Île-de-France', ' ile de   france '), true);
  assert.equal(sameChoice('Permis B.', 'permis b'), true);
  assert.equal(sameChoice('Madame', 'Monsieur'), false);
  assert.equal(sameChoice('', ''), false);
  assert.equal(sameChoice('...', '  '), false);
});

// ---- loadSources ----

test('loadSources reads the closed list from a fixture root', () => {
  withRoot({}, (root) => {
    const s = loadSources(root, 7);
    const v = s.values;
    assert.deepEqual(v['identite.prenom'], { kind: 'texte', value: 'Camille' });
    assert.equal(v['identite.nom'].value, 'Test');
    assert.equal(v['identite.email'].value, 'camille@example.com');
    assert.equal(v['identite.telephone'].value, '06 12 34 56 78');
    assert.equal(v['identite.ville'].value, 'Lyon');
    assert.equal(v['identite.linkedin'].value, 'https://www.linkedin.com/in/camille-test');
    assert.equal(v['identite.civilite'].value, 'Madame');
    assert.deepEqual(v.cv, { kind: 'fichier', value: join(root, 'output', '007-exemple-cv.pdf') });
    assert.equal(v.lettre, undefined, 'letter a_completer: no letter file');
    assert.equal(v['lettre.texte'], undefined);
    assert.equal(s.letterReady, false);
    assert.equal(v.message.value, 'Bonjour, voici ma candidature.');
    assert.equal(v['reponse.0'].value, 'Sous un mois.');
    assert.equal(v['reponse.1'], undefined, 'a blank answer is absent');
    assert.equal(v.source.value, 'Site de l’entreprise');
    assert.equal(v['kit.notice'].value, '30 jours');
    assert.equal(v['kit.salary_digits'].value, '42000');
    assert.equal(v['kit.salary_sentence'].kind, 'texte');
    assert.equal(v['kit.driving_licence'].value, 'Permis B');
    assert.equal(v['kit.years_experience'].value, '8');
    assert.equal(v['kit.agent_public'].value, 'Non');
    assert.equal(v['kit.mobility'], undefined, 'a kit value that is not set is absent');
    assert.equal(v['offre.lieu'].value, 'Bourg-Exemple');
    assert.deepEqual(v.consentement, { kind: 'case', value: true });
    assert.equal(v.vide.value, '');
    assert.deepEqual(KIT_SOURCE_KEYS, ['notice', 'salary_digits', 'salary_sentence', 'mobility', 'driving_licence', 'years_experience', 'agent_public']);
    // nothing outside the closed list
    const known = /^(identite\.(prenom|nom|email|telephone|ville|linkedin|civilite)|cv|lettre|lettre\.texte|message|reponse\.\d+|source|kit\.[a-z_]+|offre\.lieu|consentement|vide)$/;
    for (const k of Object.keys(v)) assert.match(k, known);
  });
});

test('loadSources: a ready letter gives the file and the text', () => {
  const letter = { state: 'prete', why: 'Parce que.', why_at: '2026-12-14T10:00:00Z', pdf: 'output/007-exemple-lettre.pdf', text: 'Madame, Monsieur,\nVoici ma lettre.' };
  withRoot({ letter }, (root) => {
    const s = loadSources(root, 7);
    assert.deepEqual(s.values.lettre, { kind: 'fichier', value: join(root, 'output', '007-exemple-lettre.pdf') });
    assert.equal(s.values['lettre.texte'].value, 'Madame, Monsieur,\nVoici ma lettre.');
    assert.equal(s.letterReady, true);
  });
  // not prete: nothing, even with a file and a text recorded
  withRoot({ letter: { ...letter, state: 'a_completer' } }, (root) => {
    const s = loadSources(root, 7);
    assert.equal(s.values.lettre, undefined);
    assert.equal(s.values['lettre.texte'], undefined);
    assert.equal(s.letterReady, false);
  });
  // prete but the PDF is missing: only the text
  withRoot({ letter: { ...letter, pdf: 'output/absent.pdf' } }, (root) => {
    const s = loadSources(root, 7);
    assert.equal(s.values.lettre, undefined);
    assert.ok(s.values['lettre.texte']);
  });
});

test('loadSources: a file outside the data root is absent', () => {
  withRoot({ cv: { pdf: '../hors.pdf', html: 'output/x.html' } }, (root) => {
    writeFileSync(join(root, '..', 'hors.pdf'), '%PDF');
    try {
      const s = loadSources(root, 7);
      assert.equal(s.values.cv, undefined);
      assert.ok(s.values.message, 'the rest of the dossier is read');
    } finally { rmSync(join(root, '..', 'hors.pdf'), { force: true }); }
  });
  withRoot({ cv: { pdf: '/etc/hostname', html: 'output/x.html' } }, (root) => {
    assert.equal(loadSources(root, 7).values.cv, undefined);
  });
  // a symlink inside the root that points outside it
  withRoot({}, (root) => {
    const outside = mkdtempSync(join(tmpdir(), 'dehors-'));
    try {
      writeFileSync(join(outside, 'secret.pdf'), '%PDF secret');
      symlinkSync(join(outside, 'secret.pdf'), join(root, 'output', 'lien.pdf'));
      writeFileSync(join(root, 'data', 'dossiers.json'), JSON.stringify({ schema: 1, dossiers: { 7: dossier({ cv: { pdf: 'output/lien.pdf', html: 'output/x.html' } }) } }));
      assert.equal(loadSources(root, 7).values.cv, undefined);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });
});

test('loadSources: no dossier, no profile, a damaged store: only what exists', () => {
  withRoot({}, (root) => {
    const none = loadSources(root, 99);
    assert.equal(none.values.cv, undefined);
    assert.equal(none.values.message, undefined);
    assert.equal(none.values['offre.lieu'], undefined);
    assert.ok(none.values['identite.prenom'], 'the identity does not depend on the dossier');
    assert.ok(none.values.consentement && none.values.vide);
    writeFileSync(join(root, 'data', 'dossiers.json'), '{nope');
    const bad = loadSources(root, 7);
    assert.equal(bad.values.cv, undefined);
    assert.equal(bad.values.message, undefined);
    rmSync(join(root, 'config', 'profile.yml'));
    const noProfile = loadSources(root, 7);
    assert.equal(noProfile.values['identite.prenom'], undefined);
    assert.equal(noProfile.values['kit.notice'], undefined);
  });
});

test('sourcesSummary shows kit, civilite, lieu and source only', () => {
  withRoot({}, (root) => {
    const rows = sourcesSummary(loadSources(root, 7));
    const by = Object.fromEntries(rows.map((r) => [r.source, r]));
    assert.equal(by['kit.notice'].apercu, '30 jours');
    assert.equal(by['identite.civilite'].apercu, 'Madame');
    assert.equal(by['offre.lieu'].apercu, 'Bourg-Exemple');
    assert.equal(by.source.apercu, 'Site de l’entreprise');
    for (const k of ['identite.email', 'identite.telephone', 'identite.nom', 'identite.prenom', 'cv', 'message', 'reponse.0', 'consentement', 'vide']) {
      assert.equal(by[k].apercu, null, k);
    }
    assert.equal(by.cv.kind, 'fichier');
    assert.equal(by.consentement.kind, 'case');
    assert.ok(!JSON.stringify(rows).includes('camille@example.com'));
  });
});

// ---- readMapping / checkMapping ----

const F = (over) => ({ label: 'Champ', type: 'text', required: false, role: 'autre', ...over });
function inspection(fields, over = {}) {
  return { verdict: 'simple', code: null, label: null, signature: 'sig0123456789abc', fields, ...over };
}
const FIELDS = [
  F({ key: 'candidate[first_name]', label: 'Prénom', required: true, role: 'prenom' }),
  F({ key: 'candidate[last_name]', label: 'Nom', required: true, role: 'nom' }),
  F({ key: 'candidate[email]', label: 'E-mail', type: 'email', required: true, role: 'email' }),
  F({ key: 'candidate[civilite]', label: 'Civilité', type: 'select', required: true, role: 'civilite', options: ['Madame', 'Monsieur'] }),
  F({ key: 'resume', label: 'CV', type: 'file', required: true, role: 'cv', accept: '.pdf' }),
  F({ key: 'q:salaire', label: 'Prétentions salariales', type: 'select', required: true, options: SALARY }),
  F({ key: 'q:message', label: 'Message', type: 'textarea', required: false, role: 'message' }),
  F({ key: 'q:conso', label: 'J’accepte le traitement de mes données personnelles pour cette candidature', type: 'checkbox', required: true, role: 'consentement', options: ['J’accepte'] }),
];
const MAP = (fields, over = {}) => ({ schema: 1, num: 7, signature: 'sig0123456789abc', fields, ...over });
const GOOD = [
  { key: 'candidate[first_name]', source: 'identite.prenom' },
  { key: 'candidate[last_name]', source: 'identite.nom' },
  { key: 'candidate[email]', source: 'identite.email' },
  { key: 'candidate[civilite]', source: 'identite.civilite', option: 'Madame' },
  { key: 'resume', source: 'cv' },
  { key: 'q:salaire', source: 'kit.salary_digits', option: '40 000€ - 45 000€' },
  { key: 'q:message', source: 'message' },
  { key: 'q:conso', source: 'consentement' },
];
const withSources = (fn) => withRoot({}, (root) => fn(loadSources(root, 7)));

test('checkMapping accepts a complete mapping and builds the plan', () => {
  withSources((s) => {
    // 42000 is inside one range only (40 000 - 45 000)
    const r = checkMapping(inspection(FIELDS), readMapping(JSON.stringify(MAP(GOOD))), s);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.plan.length, FIELDS.length);
    assert.deepEqual(r.plan.map((x) => x.key), FIELDS.map((f) => f.key));
    const by = Object.fromEntries(r.plan.map((x) => [x.key, x]));
    assert.deepEqual(by['candidate[first_name]'], { key: 'candidate[first_name]', label: 'Prénom', role: 'prenom', type: 'text', action: 'fill', source: 'identite.prenom', value: 'Camille' });
    assert.equal(by['candidate[civilite]'].action, 'select');
    assert.equal(by['candidate[civilite]'].option, 'Madame');
    assert.equal(by.resume.action, 'upload');
    assert.equal(by.resume.file, s.values.cv.value);
    assert.equal(by['q:salaire'].action, 'select');
    assert.equal(by['q:salaire'].option, '40 000€ - 45 000€');
    assert.equal(by['q:conso'].action, 'check');
    assert.equal(by['q:conso'].source, 'consentement');
  });
});

test('checkMapping: an optional field absent from the mapping is skipped; vide skips an optional one', () => {
  withSources((s) => {
    const fields = GOOD.filter((m) => m.key !== 'q:message');
    let r = checkMapping(inspection(FIELDS), readMapping(JSON.stringify(MAP(fields))), s);
    assert.equal(r.ok, true);
    assert.equal(r.plan.find((x) => x.key === 'q:message').action, 'skip');
    r = checkMapping(inspection(FIELDS), readMapping(JSON.stringify(MAP([...fields, { key: 'q:message', source: 'vide' }]))), s);
    assert.equal(r.ok, true);
    assert.equal(r.plan.find((x) => x.key === 'q:message').action, 'skip');
    // a source that has no value is refused, even on an optional field
    r = checkMapping(inspection(FIELDS), readMapping(JSON.stringify(MAP([...fields, { key: 'q:message', source: 'reponse.5' }]))), s);
    assert.equal(r.code, 'illisible');
  });
});

test('checkMapping refuses a changed signature, an unknown source and free text', () => {
  withSources((s) => {
    const ins = inspection(FIELDS);
    const refuse = (map, code, i = ins) => {
      const r = checkMapping(i, map, s);
      assert.equal(r.ok, false, JSON.stringify(map));
      assert.equal(r.code, code);
      assert.ok(RAISONS[code], code);
      assert.equal(typeof r.label, 'string');
    };
    refuse(MAP(GOOD, { signature: 'autresignature00' }), 'formulaire_change');
    refuse(MAP(GOOD, { num: 8 }), 'formulaire_change');
    refuse(MAP(GOOD), 'formulaire_change', inspection(FIELDS, { signature: null }));
    refuse(MAP(GOOD), 'formulaire_change', inspection(FIELDS, { signature: 'autresignature00' }));
    refuse(MAP([...GOOD, { key: 'q:inconnue', source: 'vide' }]), 'illisible');
    refuse(MAP([...GOOD, { key: 'q:message', source: 'message' }]), 'illisible');
    refuse(MAP(GOOD.map((m) => (m.key === 'q:message' ? { key: m.key, source: 'texte-libre' } : m))), 'illisible');
    refuse(MAP(GOOD.map((m) => (m.key === 'q:message' ? { key: m.key, source: 'kit.mot_de_passe' } : m))), 'illisible');
    refuse(MAP(GOOD.map((m) => (m.key === 'q:message' ? { key: m.key, source: 'reponse.x' } : m))), 'illisible');
    refuse(MAP(GOOD.map((m) => (m.key === 'q:message' ? { key: m.key, source: '__proto__' } : m))), 'illisible');
    // free text can not even be read
    const free = MAP(GOOD.map((m) => (m.key === 'q:message' ? { key: m.key, source: 'message', value: 'Je suis très motivée' } : m)));
    assert.throws(() => readMapping(JSON.stringify(free)));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), note: 'texte' })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), fields: [{ key: 'a', source: 'vide', option: 3 }] })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), fields: [{ key: 'a', source: 'vide', option: 'x'.repeat(201) }] })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), schema: 2 })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), num: '7' })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), signature: 5 })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), fields: {} })));
    assert.throws(() => readMapping(JSON.stringify({ ...MAP(GOOD), fields: ['x'] })));
    assert.throws(() => readMapping('{nope'));
    assert.throws(() => readMapping('[]'));
    assert.throws(() => readMapping(JSON.stringify({ schema: 1, num: 7, fields: [] })));
    assert.equal(readMapping(JSON.stringify(MAP([{ key: 'a', source: 'vide', option: 'x'.repeat(200) }]))).fields[0].option.length, 200);
    // a form that is not simple is not mapped
    refuse(MAP(GOOD), 'captcha', inspection(FIELDS, { verdict: 'non_simple', code: 'captcha', label: 'ce site refuse les envois automatiques' }));
    refuse(MAP(GOOD), 'illisible', inspection([]));
  });
});

test('a source that does not fit the field type is illisible', () => {
  withSources((s) => {
    const ins = inspection(FIELDS);
    const swap = (key, entry) => MAP(GOOD.map((m) => (m.key === key ? { key, ...entry } : m)));
    const bad = (map) => { const r = checkMapping(ins, readMapping(JSON.stringify(map)), s); assert.equal(r.ok, false); assert.equal(r.code, 'illisible'); };
    bad(swap('resume', { source: 'message' }));            // a file takes cv or lettre only
    bad(swap('resume', { source: 'lettre' }));             // the CV field takes the CV
    bad(swap('candidate[first_name]', { source: 'cv' })); // a text field takes no file
    bad(swap('candidate[first_name]', { source: 'consentement' })); // consentement only on a consent box
    bad(swap('q:message', { source: 'consentement' }));
    bad(swap('candidate[first_name]', { source: 'offre.lieu' })); // offre.lieu only picks an option
    bad(swap('candidate[first_name]', { source: 'identite.prenom', option: 'Camille' })); // no option on a text field
    bad(swap('q:conso', { source: 'identite.nom' }));      // a consent box takes consentement only
    bad(swap('candidate[civilite]', { source: 'identite.civilite' })); // a choice needs its option
    bad(swap('candidate[civilite]', { source: 'cv', option: 'Madame' }));
  });
});

test('a required newsletter box stops with case_interdite', () => {
  withSources((s) => {
    const news = F({ key: 'q:news', label: 'Je souhaite recevoir la newsletter et les offres de nos partenaires', type: 'checkbox', required: true, role: 'engagement', options: ['Oui'] });
    const ins = inspection([...FIELDS, news]);
    for (const extra of [[], [{ key: 'q:news', source: 'consentement' }], [{ key: 'q:news', source: 'vide' }]]) {
      const r = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, ...extra]))), s);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'case_interdite');
      assert.equal(r.label, news.label);
    }
    // optional: never ticked, even when the mapping says to
    const opt = { ...news, required: false };
    const r = checkMapping(inspection([...FIELDS, opt]), readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:news', source: 'consentement' }]))), s);
    assert.equal(r.ok, true);
    assert.equal(r.plan.find((x) => x.key === 'q:news').action, 'skip');
    assert.equal(r.plan.every((x) => x.key !== 'q:news' || x.value === undefined), true);
  });
});

test('a required free-text question without source stops with question', () => {
  withSources((s) => {
    const q = F({ key: 'q:pourquoi', label: 'Quelle est votre plus grande réussite ?', type: 'textarea', required: true });
    const ins = inspection([...FIELDS, q]);
    for (const extra of [[], [{ key: 'q:pourquoi', source: 'vide' }]]) {
      const r = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, ...extra]))), s);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'question');
      assert.equal(r.label, q.label);
    }
    // an answer of the dossier does answer it
    const ok = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:pourquoi', source: 'reponse.0' }]))), s);
    assert.equal(ok.ok, true);
    assert.equal(ok.plan.find((x) => x.key === 'q:pourquoi').value, 'Sous un mois.');
    // a required consent box left out of the mapping is a question too
    const r = checkMapping(inspection(FIELDS), readMapping(JSON.stringify(MAP(GOOD.filter((m) => m.key !== 'q:conso')))), s);
    assert.equal(r.code, 'question');
  });
});

test('a required letter without a ready letter stops with lettre', () => {
  withSources((s) => {
    const letter = F({ key: 'q:lettre', label: 'Lettre de motivation', type: 'file', required: true, role: 'lettre', accept: '.pdf' });
    const ins = inspection([...FIELDS, letter]);
    for (const extra of [[], [{ key: 'q:lettre', source: 'vide' }]]) {
      const r = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, ...extra]))), s);
      assert.equal(r.ok, false);
      assert.equal(r.code, 'lettre');
    }
    // a mapping that names a letter that does not exist is refused
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:lettre', source: 'lettre' }]))), s).code, 'illisible');
    const area = F({ key: 'q:lettre', label: 'Lettre de motivation', type: 'textarea', required: true, role: 'lettre' });
    assert.equal(checkMapping(inspection([...FIELDS, area]), readMapping(JSON.stringify(MAP(GOOD))), s).code, 'lettre');
    // an optional letter field is just skipped
    const optional = checkMapping(inspection([...FIELDS, { ...letter, required: false }]), readMapping(JSON.stringify(MAP(GOOD))), s);
    assert.equal(optional.ok, true);
  });
  const letter = { state: 'prete', why: 'x', why_at: '2026-12-14T10:00:00Z', pdf: 'output/007-exemple-lettre.pdf', text: 'Voici ma lettre.' };
  withRoot({ letter }, (root) => {
    const s = loadSources(root, 7);
    const file = F({ key: 'q:lettre', label: 'Lettre de motivation', type: 'file', required: true, role: 'lettre', accept: '.pdf' });
    const r = checkMapping(inspection([...FIELDS, file]), readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:lettre', source: 'lettre' }]))), s);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.plan.find((x) => x.key === 'q:lettre').file, s.values.lettre.value);
    const area = F({ key: 'q:lettre', label: 'Lettre de motivation', type: 'textarea', required: true, role: 'lettre' });
    const t = checkMapping(inspection([...FIELDS, area]), readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:lettre', source: 'lettre.texte' }]))), s);
    assert.equal(t.ok, true);
    assert.equal(t.plan.find((x) => x.key === 'q:lettre').value, 'Voici ma lettre.');
    // available, but not mapped: still a question
    assert.equal(checkMapping(inspection([...FIELDS, file]), readMapping(JSON.stringify(MAP(GOOD))), s).code, 'question');
  });
});

test('a choice must repeat its source', () => {
  withSources((s) => {
    const ins = inspection(FIELDS);
    const civ = (option) => MAP(GOOD.map((m) => (m.key === 'candidate[civilite]' ? { ...m, option } : m)));
    // identite.civilite is « Madame »: the option « Monsieur » is refused
    const r = checkMapping(ins, readMapping(JSON.stringify(civ('Monsieur'))), s);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'illisible');
    // an option that is not in the form
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(civ('Madame '))), s).ok, false);
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(civ('Autre'))), s).ok, false);
    // salary: the option must be the range of the digits (42000 -> 40 000 - 45 000)
    const sal = (option) => MAP(GOOD.map((m) => (m.key === 'q:salaire' ? { ...m, option } : m)));
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(sal('30 000€ - 35 000€'))), s).ok, false);
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(sal('40 000€ - 45 000€'))), s).ok, true);
  });
  // a salary on a border: no option is right, the mapping is refused
  withRoot({}, (root) => {
    writeFileSync(join(root, 'config', 'profile.yml'), PROFILE.replace('42000', '40000'));
    const s = loadSources(root, 7);
    const r = checkMapping(inspection(FIELDS), readMapping(JSON.stringify(MAP(GOOD))), s);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'illisible');
  });
});

test('a notice, a location and a plain choice are checked against their source', () => {
  withSources((s) => {
    const prefs = [
      F({ key: 'q:preavis', label: 'Préavis', type: 'radio', required: true, options: ['Immédiate', '1 mois', '2 mois', '+ 3 mois'] }),
      F({ key: 'q:lieu', label: 'Ville du poste', type: 'combobox', required: false, options: ['Lyon', 'Bourg-Exemple', 'Paris'] }),
      F({ key: 'q:agent', label: 'Êtes-vous agent public ?', type: 'radio', required: true, options: ['Oui', 'Non'] }),
    ];
    const ins = inspection([...FIELDS, ...prefs]);
    const good = [...GOOD, { key: 'q:preavis', source: 'kit.notice', option: '1 mois' }, { key: 'q:lieu', source: 'offre.lieu', option: 'Bourg-Exemple' }, { key: 'q:agent', source: 'kit.agent_public', option: 'Non' }];
    const r = checkMapping(ins, readMapping(JSON.stringify(MAP(good))), s);
    assert.equal(r.ok, true, JSON.stringify(r));
    const by = Object.fromEntries(r.plan.map((x) => [x.key, x]));
    assert.equal(by['q:preavis'].action, 'check');
    assert.equal(by['q:lieu'].action, 'select');
    assert.equal(by['q:agent'].option, 'Non');
    const swap = (key, option) => MAP(good.map((m) => (m.key === key ? { ...m, option } : m)));
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(swap('q:preavis', '2 mois'))), s).ok, false);
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(swap('q:lieu', 'Paris'))), s).ok, false);
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(swap('q:agent', 'Oui'))), s).ok, false);
  });
});

test('a kit source on a text field fills the value; a text field with a file source is refused', () => {
  withSources((s) => {
    const area = F({ key: 'q:salaire-libre', label: 'Prétentions', type: 'text', required: true });
    const r = checkMapping(inspection([...FIELDS, area]), readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:salaire-libre', source: 'kit.salary_sentence' }]))), s);
    assert.equal(r.ok, true);
    assert.equal(r.plan.find((x) => x.key === 'q:salaire-libre').value, 'Autour de 42 k€ brut annuel.');
  });
});

test('a file field of role autre takes vide only; required, it stops the send', () => {
  withSources((s) => {
    const photo = F({ key: 'q:photo', label: 'Photo', type: 'file', required: false, role: 'autre', accept: 'image/*' });
    const ins = inspection([...FIELDS, photo]);
    for (const source of ['cv', 'lettre', 'message']) {
      const r = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:photo', source }]))), s);
      assert.equal(r.ok, false, source);
      assert.equal(r.code, 'illisible', source);
    }
    const ok = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:photo', source: 'vide' }]))), s);
    assert.equal(ok.ok, true);
    assert.equal(ok.plan.find((x) => x.key === 'q:photo').action, 'skip');
    assert.equal(checkMapping(ins, readMapping(JSON.stringify(MAP(GOOD))), s).ok, true);
    const req = inspection([...FIELDS, { ...photo, required: true }]);
    for (const extra of [[], [{ key: 'q:photo', source: 'vide' }]]) {
      const r = checkMapping(req, readMapping(JSON.stringify(MAP([...GOOD, ...extra]))), s);
      assert.equal(r.code, 'question');
      assert.equal(r.label, 'Photo');
    }
  });
});

// ---- fix round 1 ----

test('fix round 1: notice ranges are read with their bounds', () => {
  const words = ['Moins de 1 mois', 'Entre 1 et 3 mois', 'Plus de 3 mois'];
  assert.equal(noticeOption(words, '1 mois'), 'Entre 1 et 3 mois');
  assert.equal(noticeOption(words, '2 mois'), 'Entre 1 et 3 mois');
  assert.equal(noticeOption(words, '15 jours'), 'Moins de 1 mois');
  assert.equal(noticeOption(words, '4 mois'), 'Plus de 3 mois');
  const signs = ['< 1 mois', '1 à 3 mois', '> 3 mois'];
  assert.equal(noticeOption(signs, '1 mois'), '1 à 3 mois');
  assert.equal(noticeOption(signs, '3 mois'), '1 à 3 mois');
  // a list where the period is on no bound or on two is refused
  assert.equal(noticeOption(['Moins de 1 mois', '1 mois et plus'], '1 mois'), '1 mois et plus');
  assert.equal(noticeOption(['1 à 3 mois', '3 à 6 mois'], '3 mois'), null);
  assert.equal(noticeOption(['Moins de 1 mois', 'Plus de 3 mois'], '2 mois'), null);
});

test('fix round 1: salary lists in months, with a small lower bound or in thousands', () => {
  assert.equal(salaryOption(['Moins de 2 000 €/mois', '2 000 - 3 000 €/mois', 'Plus de 3 000 €/mois'], '30000'), null);
  assert.equal(salaryOption(['Moins de 30 000 €', 'Plus de 30 000 € par jour'], '20000'), null);
  assert.equal(salaryOption(['30 - 35 000 €', 'Plus de 35 000 €'], '20000'), null);
  assert.equal(salaryOption(['30 - 35 000 €', 'Plus de 35 000 €'], '32000'), '30 - 35 000 €');
  assert.equal(salaryOption(['35-40 K€', '40-45 K€'], '37000'), '35-40 K€');
  assert.equal(salaryOption(['30k - 35k', '35k - 40k'], '31000'), '30k - 35k');
  assert.equal(salaryOption(['0 - 30 000', '30 000 - 60 000'], '42000'), null);
  assert.equal(salaryOption(['Moins de 45 000 €', 'Au-delà de 45 000 €'], '50000'), 'Au-delà de 45 000 €');
});

test('fix round 1: sameChoice keeps signs; a plain choice needs exactly one matching option', () => {
  assert.equal(sameChoice('< 10 ans', '10 ans'), false);
  assert.equal(sameChoice('+ 3 mois', '3 mois'), false);
  assert.equal(sameChoice('-5', '5'), false);
  assert.equal(sameChoice('> 10', '>10'), true);
  assert.equal(sameChoice('Île-de-France', 'ile de france'), true);
  withSources((s) => {
    const years = F({ key: 'q:annees', label: 'Années d’expérience', type: 'radio', required: true, options: ['<10', '10+', '10'] });
    const ins = inspection([...FIELDS, years]);
    const tenSources = { ...s, values: { ...s.values, 'kit.years_experience': { kind: 'texte', value: '10' } } };
    const ok = checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:annees', source: 'kit.years_experience', option: '10' }]))), tenSources);
    assert.equal(ok.ok, true, JSON.stringify(ok));
    for (const o of ['<10', '10+']) assert.equal(checkMapping(ins, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:annees', source: 'kit.years_experience', option: o }]))), tenSources).code, 'illisible');
    const twice = inspection([...FIELDS, { ...years, options: ['10', '10 '] }]);
    assert.equal(checkMapping(twice, readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:annees', source: 'kit.years_experience', option: '10' }]))), tenSources).code, 'illisible');
  });
});

test('fix round 1: the source suits the role of the field', () => {
  withSources((s) => {
    const bad = (fields, entry) => checkMapping(inspection(fields), readMapping(JSON.stringify(MAP(GOOD.map((m) => (m.key === entry.key ? entry : m))))), s);
    assert.equal(bad(FIELDS, { key: 'candidate[email]', source: 'identite.prenom' }).code, 'illisible');
    assert.equal(bad(FIELDS, { key: 'candidate[first_name]', source: 'identite.nom' }).code, 'illisible');
    assert.equal(bad(FIELDS, { key: 'q:message', source: 'identite.email' }).code, 'illisible');
    const years = F({ key: 'q:annees', label: 'Expérience', type: 'radio', required: true, options: ['0 - 2', '3 - 5', '10 +'] });
    const r = checkMapping(inspection([...FIELDS, years]), readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:annees', source: 'kit.salary_digits', option: '10 +' }]))), s);
    assert.equal(r.code, 'illisible');
    // a letter field takes the letter only
    const area = F({ key: 'q:lettre', label: 'Lettre de motivation', type: 'textarea', required: false, role: 'lettre' });
    assert.equal(checkMapping(inspection([...FIELDS, area]), readMapping(JSON.stringify(MAP([...GOOD, { key: 'q:lettre', source: 'message' }]))), s).code, 'illisible');
  });
});

test('fix round 1: duplicate inspection keys are refused', () => {
  withSources((s) => {
    const dup = [...FIELDS, { ...FIELDS[0] }];
    assert.equal(checkMapping(inspection(dup), readMapping(JSON.stringify(MAP(GOOD))), s).code, 'illisible');
  });
});

test('fix round 1: a required letter file with only the letter text stops with lettre', () => {
  const letter = { state: 'prete', why: 'x', why_at: '2026-12-14T10:00:00Z', pdf: null, text: 'Voici ma lettre.' };
  withRoot({ letter }, (root) => {
    const s = loadSources(root, 7);
    assert.ok(s.values['lettre.texte']);
    assert.equal(s.values.lettre, undefined);
    const file = F({ key: 'q:lettre', label: 'Lettre de motivation', type: 'file', required: true, role: 'lettre', accept: '.pdf' });
    for (const extra of [[], [{ key: 'q:lettre', source: 'lettre.texte' }]]) {
      const r = checkMapping(inspection([...FIELDS, file]), readMapping(JSON.stringify(MAP([...GOOD, ...extra]))), s);
      assert.equal(r.code, 'lettre');
    }
  });
});
