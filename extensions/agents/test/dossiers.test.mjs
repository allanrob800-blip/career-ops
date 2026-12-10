import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import {
  readDossiers, writeDossiers, validateDossier, normalizeText, setWhy, addRetouche, setValidated, clearValidated,
  validateContact, isLinkedInProfileUrl, isLinkedInSearchUrl, setContacted, purgeContact,
} from '../lib/dossiers.mjs';

const FIXTURE_ROOT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'root');

const AT = '2026-11-27T08:00:00Z';

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agents-dossiers-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

// A complete dossier as the file contract describes it (fictional).
function dossier(over = {}) {
  return {
    state: 'pret',
    prepared_at: '2026-11-26T07:55:00Z',
    report_num: 3,
    cv: { pdf: 'output/003-cedre-energie-cv.pdf', html: 'output/003-cedre-energie-cv.html' },
    letter: { state: 'a_completer', why: null, why_at: null, pdf: null },
    message: 'Bonjour, je vous propose ma candidature.',
    answers: [{ q: 'Disponibilité ?', a: 'Sous un mois.' }],
    strategy: 'output/003-cedre-energie-strategie.json',
    check: { ok: true, reasons: [] },
    retouches: [],
    ...over,
  };
}
const storeWith = (d = dossier()) => ({ schema: 1, dossiers: { 3: d } });

test('readDossiers: absent file gives an empty store', () => withTmp((root) => {
  assert.deepEqual(readDossiers(root), { schema: 1, dossiers: {} });
}));

test('readDossiers: invalid JSON throws', () => withTmp((root) => {
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'dossiers.json'), '{"schema": 1, "dossiers": {');
  assert.throws(() => readDossiers(root), SyntaxError);
}));

test('readDossiers: a JSON document of another shape throws', () => withTmp((root) => {
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'dossiers.json'), '{"schema": 2, "dossiers": {}}');
  assert.throws(() => readDossiers(root), /schema/);
  writeFileSync(join(root, 'data', 'dossiers.json'), '[]');
  assert.throws(() => readDossiers(root), /schema/);
}));

test('readDossiers: reads the fixture store', () => {
  const store = readDossiers(FIXTURE_ROOT);
  assert.deepEqual(Object.keys(store.dossiers).sort(), ['1', '3']);
  for (const d of Object.values(store.dossiers)) assert.equal(validateDossier(d), null);
});

test('writeDossiers then readDossiers give back the same object, and no .tmp file is left', () => withTmp((root) => {
  const store = storeWith(dossier({ letter: { state: 'a_completer', why: 'Une raison « précise ».', why_at: AT, pdf: null } }));
  writeDossiers(root, store);
  assert.deepEqual(readDossiers(root), store);
  writeDossiers(root, store); // overwrite in place
  assert.deepEqual(readDossiers(root), store);
  assert.deepEqual(readdirSync(join(root, 'data')), ['dossiers.json']);
  assert.ok(readFileSync(join(root, 'data', 'dossiers.json'), 'utf8').endsWith('\n'));
}));

test('writeDossiers refuses a store of another shape and leaves nothing behind', () => withTmp((root) => {
  assert.throws(() => writeDossiers(root, { schema: 1 }), /schema/);
  assert.throws(() => writeDossiers(root, null), /schema/);
  assert.deepEqual(readdirSync(root).flatMap((d) => readdirSync(join(root, d))), []);
}));

test('normalizeText collapses whitespace, trims, and refuses empty, long or control text', () => {
  assert.equal(normalizeText('a\n\n b'), 'a b');
  assert.equal(normalizeText('  Pourquoi\tcette   entreprise ?  '), 'Pourquoi cette entreprise ?');
  assert.equal(normalizeText('a'.repeat(500)), 'a'.repeat(500));
  assert.equal(normalizeText('a'.repeat(501)), null);
  assert.equal(normalizeText(`  ${'a'.repeat(500)}  `), 'a'.repeat(500), 'edges are trimmed before the length check');
  assert.equal(normalizeText('é'.repeat(500)), 'é'.repeat(500));
  assert.equal(normalizeText(''), null);
  assert.equal(normalizeText(' \n\t '), null);
  assert.equal(normalizeText('a\u0000b'), null);
  assert.equal(normalizeText('a\u0007b'), null);
  assert.equal(normalizeText('a\u009Fb'), null);
  assert.equal(normalizeText(null), null);
  assert.equal(normalizeText(42), null);
  assert.equal(normalizeText('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>', 'escaping is the display side’s job');
});

test('setWhy on an existing dossier sets letter.why and why_at without changing state', () => {
  const store = storeWith();
  assert.deepEqual(setWhy(store, 3, '  Leur mission\n me parle.  ', AT), { ok: true });
  const d = store.dossiers['3'];
  assert.equal(d.letter.why, 'Leur mission me parle.');
  assert.equal(d.letter.why_at, AT);
  assert.equal(d.letter.state, 'a_completer');
  assert.equal(d.state, 'pret');
  assert.equal(validateDossier(d), null);
});

test('setWhy accepts the number as a string key too', () => {
  const store = storeWith();
  assert.deepEqual(setWhy(store, '3', 'Raison.', AT), { ok: true });
  assert.equal(store.dossiers['3'].letter.why, 'Raison.');
});

test('setWhy / addRetouche on an unknown number: no dossier for this application', () => {
  const store = storeWith();
  const before = structuredClone(store);
  assert.deepEqual(setWhy(store, 99, 'Raison.', AT), { ok: false, reason: 'no dossier for this application' });
  assert.deepEqual(addRetouche(store, 99, 'Retouche.', AT), { ok: false, reason: 'no dossier for this application' });
  assert.deepEqual(addRetouche(store, 'abc', 'Retouche.', AT), { ok: false, reason: 'no dossier for this application' });
  assert.deepEqual(store, before);
});

test('setWhy / addRetouche refuse invalid text or date and change nothing', () => {
  const store = storeWith();
  const before = structuredClone(store);
  for (const fn of [setWhy, addRetouche]) {
    assert.equal(fn(store, 3, 'a'.repeat(501), AT).ok, false);
    assert.equal(fn(store, 3, '   ', AT).ok, false);
    assert.equal(fn(store, 3, 'a\u0000b', AT).ok, false);
    assert.equal(fn(store, 3, 'Texte.', 'hier').ok, false);
    assert.equal(fn(store, 3, 'Texte.', null).ok, false);
  }
  assert.deepEqual(store, before);
});

test('addRetouche appends {text, at, done_at:null} and sets state to a_refaire', () => {
  for (const state of ['pret', 'a_verifier', 'a_refaire']) {
    const store = storeWith(dossier({ state, retouches: [{ text: 'Ancienne.', at: '2026-11-20T10:00:00Z', done_at: '2026-11-21T07:50:00Z' }] }));
    assert.deepEqual(addRetouche(store, 3, 'Raccourcir\n\nle résumé.', AT), { ok: true });
    const d = store.dossiers['3'];
    assert.equal(d.state, 'a_refaire');
    assert.deepEqual(d.retouches, [
      { text: 'Ancienne.', at: '2026-11-20T10:00:00Z', done_at: '2026-11-21T07:50:00Z' },
      { text: 'Raccourcir le résumé.', at: AT, done_at: null },
    ]);
    assert.equal(validateDossier(d), null);
  }
});

test('validateDossier accepts the contract shape', () => {
  assert.equal(validateDossier(dossier()), null);
  assert.equal(validateDossier(dossier({ state: 'a_verifier', check: { ok: false, reasons: ['titre différent'] } })), null);
  assert.equal(validateDossier(dossier({ letter: { state: 'prete', why: 'Raison.', why_at: AT, pdf: 'output/003-lettre.pdf' } })), null);
});

test('validateDossier names the first problem', () => {
  const bad = [
    null,
    [],
    dossier({ state: 'ready' }),
    dossier({ prepared_at: 'hier' }),
    dossier({ report_num: 0 }),
    dossier({ report_num: '3' }),
    dossier({ cv: { pdf: 'output/cv.pdf' } }),
    dossier({ cv: { pdf: '/etc/passwd', html: 'output/cv.html' } }),
    dossier({ cv: { pdf: '../outside.pdf', html: 'output/cv.html' } }),
    dossier({ letter: { state: 'done', why: null, why_at: null, pdf: null } }),
    dossier({ letter: { state: 'a_completer', why: 7, why_at: null, pdf: null } }),
    dossier({ letter: { state: 'a_completer', why: null, why_at: 'hier', pdf: null } }),
    dossier({ message: 'x'.repeat(1201) }),
    dossier({ answers: [{ q: 'Q' }] }),
    dossier({ answers: {} }),
    dossier({ strategy: '' }),
    dossier({ check: { ok: 'yes', reasons: [] } }),
    dossier({ check: { ok: true, reasons: [1] } }),
    dossier({ retouches: [{ text: 'T', at: AT }] }),
    dossier({ retouches: [{ text: '', at: AT, done_at: null }] }),
    dossier({ retouches: null }),
    dossier({ validated_at: 'hier' }),
    dossier({ validated_at: 42 }),
    dossier({ validated_at: '' }),
  ];
  for (const d of bad) {
    const r = validateDossier(d);
    assert.equal(typeof r, 'string', `expected a reason for ${JSON.stringify(d)?.slice(0, 120)}`);
    assert.ok(r.length > 0);
  }
  assert.equal(validateDossier(dossier({ message: 'x'.repeat(1200) })), null);
});

test('origin must be routine or cap-session', () => {
  assert.equal(validateDossier(dossier()), null);
  assert.equal(validateDossier(dossier({ origin: 'routine' })), null);
  assert.equal(validateDossier(dossier({ origin: 'cap-session' })), null);
  for (const o of ['session', '', null, 3]) assert.match(validateDossier(dossier({ origin: o })), /origin/);
});

// ---- validated_at: the candidate's « Valider pour envoi » ----
test('validateDossier: validated_at may be absent, null or an ISO date', () => {
  assert.equal(validateDossier(dossier()), null);
  assert.equal(validateDossier(dossier({ validated_at: null })), null);
  assert.equal(validateDossier(dossier({ validated_at: AT })), null);
  assert.match(validateDossier(dossier({ validated_at: 'demain' })), /validated_at/);
});

test('setValidated on a ready dossier sets validated_at, nothing else', () => {
  const store = storeWith();
  const before = structuredClone(store.dossiers['3']);
  assert.deepEqual(setValidated(store, 3, AT, '2026-11-26T07:55:00Z'), { ok: true });
  assert.deepEqual(store.dossiers['3'], { ...before, validated_at: AT });
  assert.equal(validateDossier(store.dossiers['3']), null);
  assert.deepEqual(setValidated(store, '3', AT, '2026-11-26T07:55:00Z'), { ok: true }, 'the number as a string key too');
});

test('setValidated on an already validated dossier keeps the first date', () => {
  const store = storeWith(dossier({ validated_at: '2026-11-26T09:00:00Z' }));
  assert.deepEqual(setValidated(store, 3, AT, '2026-11-26T07:55:00Z'), { ok: true });
  assert.equal(store.dossiers['3'].validated_at, '2026-11-26T09:00:00Z');
});

test('setValidated refuses a dossier that is not ready, an unknown number or a bad date, and changes nothing', () => {
  for (const state of ['a_verifier', 'a_refaire']) {
    const store = storeWith(dossier({ state }));
    const before = structuredClone(store);
    assert.deepEqual(setValidated(store, 3, AT, '2026-11-26T07:55:00Z'), { ok: false, reason: 'dossier not ready' });
    assert.deepEqual(store, before);
  }
  const store = storeWith();
  const before = structuredClone(store);
  assert.deepEqual(setValidated(store, 99, AT, '2026-11-26T07:55:00Z'), { ok: false, reason: 'no dossier for this application' });
  assert.deepEqual(setValidated(store, 'abc', AT, '2026-11-26T07:55:00Z'), { ok: false, reason: 'no dossier for this application' });
  assert.equal(setValidated(store, 3, 'hier', '2026-11-26T07:55:00Z').ok, false);
  assert.equal(setValidated(store, 3, null, '2026-11-26T07:55:00Z').ok, false);
  assert.deepEqual(store, before);
});

test('clearValidated sets validated_at to null, whatever the state; unknown number refused', () => {
  for (const state of ['pret', 'a_verifier', 'a_refaire']) {
    const store = storeWith(dossier({ state, validated_at: AT }));
    assert.deepEqual(clearValidated(store, 3), { ok: true });
    assert.equal(store.dossiers['3'].validated_at, null);
    assert.equal(store.dossiers['3'].state, state);
    assert.equal(validateDossier(store.dossiers['3']), null);
  }
  const plain = storeWith();
  assert.deepEqual(clearValidated(plain, 3), { ok: true }, 'never validated: still ok');
  assert.equal(plain.dossiers['3'].validated_at, null);
  const before = structuredClone(plain);
  assert.deepEqual(clearValidated(plain, 99), { ok: false, reason: 'no dossier for this application' });
  assert.deepEqual(plain, before);
});

test('addRetouche drops the validation: a dossier sent back to a_refaire must be validated again', () => {
  const store = storeWith(dossier({ validated_at: AT }));
  assert.deepEqual(addRetouche(store, 3, 'Raccourcir le message.', '2026-11-27T09:00:00Z'), { ok: true });
  assert.equal(store.dossiers['3'].state, 'a_refaire');
  assert.equal(store.dossiers['3'].validated_at, null);
  assert.equal(validateDossier(store.dossiers['3']), null);
  // a refused retouche keeps it
  const kept = storeWith(dossier({ validated_at: AT }));
  assert.equal(addRetouche(kept, 3, '   ', AT).ok, false);
  assert.equal(kept.dossiers['3'].validated_at, AT);
});

test('setValidated refuses a dossier prepared again since the page showed it (prepared_at differs, or missing)', () => {
  const store = storeWith();
  const before = structuredClone(store);
  assert.deepEqual(setValidated(store, 3, AT, '2026-11-20T07:55:00Z'), { ok: false, reason: 'dossier changed since you looked at it' });
  assert.deepEqual(setValidated(store, 3, AT), { ok: false, reason: 'dossier changed since you looked at it' });
  assert.deepEqual(store, before);
});

// « Pourquoi cette entreprise ? » drafted by Claude when the candidate has not answered (candidate's choice, 2026-11-29).
test('validateDossier: letter.why_by may be absent, "claude" or "candidat", nothing else', () => {
  for (const why_by of [undefined, 'claude', 'candidat']) {
    const letter = { state: 'a_completer', why: 'Raison.', why_at: AT, pdf: null, ...(why_by ? { why_by } : {}) };
    assert.equal(validateDossier(dossier({ letter })), null, String(why_by));
  }
  const bad = dossier({ letter: { state: 'a_completer', why: 'Raison.', why_at: AT, pdf: null, why_by: 'robot' } });
  assert.match(validateDossier(bad), /why_by/);
});

test('setWhy marks the answer as the candidate\'s, replacing a drafted one', () => {
  const store = storeWith(dossier({ letter: { state: 'a_completer', why: 'Brouillon.', why_at: AT, pdf: null, why_by: 'claude' } }));
  assert.deepEqual(setWhy(store, 3, 'Ma vraie raison.', '2026-11-28T09:00:00Z'), { ok: true });
  const l = store.dossiers['3'].letter;
  assert.equal(l.why, 'Ma vraie raison.');
  assert.equal(l.why_by, 'candidat');
});

test('setWhy on a written letter sends it back to be rewritten and drops the validation', () => {
  const store = storeWith(dossier({
    letter: { state: 'prete', why: 'Brouillon.', why_at: AT, pdf: 'output/003-cedre-energie-lettre.pdf', why_by: 'claude' },
    validated_at: '2026-11-28T08:00:00Z',
  }));
  assert.deepEqual(setWhy(store, 3, 'Ma vraie raison.', '2026-11-28T09:00:00Z'), { ok: true });
  const d = store.dossiers['3'];
  assert.equal(d.letter.state, 'a_completer');
  assert.equal(d.letter.pdf, 'output/003-cedre-energie-lettre.pdf', 'the old PDF stays until the new letter replaces it');
  assert.equal(d.validated_at, null);
  assert.equal(validateDossier(d), null);
});

// A complete contact as the data contract describes it (fictional).
function contact(over = {}) {
  return {
    name: 'Camille Test',
    title: 'Responsable recrutement',
    profile_url: 'https://www.linkedin.com/in/camille-test',
    search_url: 'https://www.linkedin.com/search/results/people/?keywords=Cedre%20Energie%20recrutement',
    source_url: 'https://example.test/equipe',
    found_at: AT,
    note: 'Trouvée sur la page équipe.',
    message: 'Bonjour, votre équipe recrute.',
    contacted_at: null,
    ...over,
  };
}

test('validateContact: accepts the full contract and the all-null variant', () => {
  assert.equal(validateContact(contact()), null);
  assert.equal(validateContact(contact({
    name: null, title: null, profile_url: null, source_url: null, found_at: null, contacted_at: null,
  })), null);
});

test('validateContact: refuses unsafe or foreign URLs', () => {
  for (const u of ['javascript:alert(1)', 'https://linkedin.com.evil.test/in/x', 'http://www.linkedin.com/in/x']) {
    assert.notEqual(validateContact(contact({ profile_url: u })), null, u);
  }
  assert.notEqual(validateContact(contact({ search_url: 'https://www.linkedin.com/in/x' })), null);
  assert.notEqual(validateContact(contact({ search_url: 'https://www.linkedin.com/search/results/all/?keywords=x' })), null);
  assert.notEqual(validateContact(contact({ search_url: null })), null);
});

test('validateContact: refuses a bad note, found_at or control character', () => {
  assert.notEqual(validateContact(contact({ note: 3 })), null);
  assert.notEqual(validateContact(contact({ found_at: 'hier' })), null);
  assert.notEqual(validateContact(contact({ name: 'Camille\u0007Test' })), null);
  assert.notEqual(validateContact(null), null);
});

test('isLinkedInProfileUrl / isLinkedInSearchUrl', () => {
  for (const u of ['https://www.linkedin.com/in/a-b', 'https://fr.linkedin.com/in/a-b/', 'https://linkedin.com/in/a-b']) {
    assert.equal(isLinkedInProfileUrl(u), true, u);
  }
  for (const u of ['https://www.linkedin.com/company/a-b', 'https://www.linkedin.com/in/', 'https://www.linkedin.com/in',
    'https://de.linkedin.com/in/a-b', 'https://example.test/in/a-b', 'not a url', null]) {
    assert.equal(isLinkedInProfileUrl(u), false, String(u));
  }
  assert.equal(isLinkedInSearchUrl('https://fr.linkedin.com/search/results/people/?keywords=x'), true);
  assert.equal(isLinkedInSearchUrl('https://www.linkedin.com/search/results/people/'), false);
  assert.equal(isLinkedInSearchUrl('https://example.test/search/results/people/?keywords=x'), false);
});

test('setContacted: sets contacted_at and keeps the first date', () => {
  const store = storeWith(dossier({ contact: contact() }));
  assert.deepEqual(setContacted(store, 3, AT), { ok: true });
  assert.equal(store.dossiers[3].contact.contacted_at, AT);
  assert.deepEqual(setContacted(store, 3, '2026-11-28T08:00:00Z'), { ok: true });
  assert.equal(store.dossiers[3].contact.contacted_at, AT);
});

test('setContacted: refuses a missing contact or dossier', () => {
  assert.deepEqual(setContacted(storeWith(), 3, AT), { ok: false, reason: 'no contact for this dossier' });
  assert.deepEqual(setContacted(storeWith(dossier({ contact: null })), 3, AT), { ok: false, reason: 'no contact for this dossier' });
  assert.deepEqual(setContacted(storeWith(), 9, AT), { ok: false, reason: 'no dossier for this application' });
});

test('purgeContact: nulls the contact, false when there was none', () => {
  const store = storeWith(dossier({ contact: contact() }));
  assert.equal(purgeContact(store, 3), true);
  assert.equal(store.dossiers[3].contact, null);
  assert.equal(purgeContact(store, 3), false);
  assert.equal(purgeContact(storeWith(), 3), false);
  assert.equal(purgeContact(storeWith(), 9), false);
});

test('validateDossier: an invalid optional contact does not invalidate the dossier', () => {
  assert.equal(validateDossier(dossier({ contact: { profile_url: 'javascript:alert(1)' } })), null);
});

test('LinkedIn URLs: whitespace, control characters, port and userinfo are refused', () => {
  const bad = [' https://www.linkedin.com/in/x', 'https://www.linkedin.com/in/x\n', 'https://www.linkedin.com/in/a\tb',
    'https://www.linkedin.com:8443/in/x', 'https://u:p@www.linkedin.com/in/x', 'https://www.linkedin.com@evil.test/in/x'];
  for (const u of bad) {
    assert.equal(isLinkedInProfileUrl(u), false, JSON.stringify(u));
    assert.notEqual(validateContact(contact({ profile_url: u })), null, JSON.stringify(u));
  }
  const search = 'https://www.linkedin.com/search/results/people/?keywords=x';
  for (const u of [` ${search}`, `${search}\n`, 'https://www.linkedin.com/search/results/people/?keywords=a\tb',
    search.replace('.com/', '.com:8443/'), search.replace('//', '//u:p@')]) {
    assert.equal(isLinkedInSearchUrl(u), false, JSON.stringify(u));
    assert.notEqual(validateContact(contact({ search_url: u })), null, JSON.stringify(u));
  }
  assert.equal(isLinkedInProfileUrl('https://WWW.LINKEDIN.COM/in/x'), true);
});

test('setContacted: refuses a non-ISO date', () => {
  const store = storeWith(dossier({ contact: contact() }));
  assert.deepEqual(setContacted(store, 3, 'hier'), { ok: false, reason: 'at must be an ISO date' });
  assert.equal(store.dossiers[3].contact.contacted_at, null);
});
