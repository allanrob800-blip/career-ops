import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readEnvois, readEnvoisForWrite, writeEnvois, addEnvoi, setEnvoi, setProof, latestFor, refusalFor, openCount,
  normalizeEnvoi, envoisPath, RAISONS, TRANSITIONS, ENVOI_STATES, MAX_ESSAIS, TTL_HOURS,
} from '../lib/envois.mjs';

function withRoot(content, fn) {
  const root = mkdtempSync(join(tmpdir(), 'envois-'));
  try {
    mkdirSync(join(root, 'data'));
    if (content !== null) writeFileSync(join(root, 'data', 'envois.json'), content);
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const URL1 = 'https://exemple.test/offre/1';
const ask = (doc, num, n, at = `2026-12-15T08:0${n}:00Z`) => addEnvoi(doc, { num, request_id: `req-${num}-${n}`, asked_at: at, url: URL1 });
const AT = '2026-12-15T09:00:00Z';

test('constants match the plan', () => {
  assert.deepEqual(ENVOI_STATES, ['demande', 'en_cours', 'envoyee', 'a_la_main', 'incertain']);
  assert.deepEqual(TRANSITIONS, { demande: ['en_cours', 'a_la_main'], en_cours: ['envoyee', 'a_la_main', 'incertain'], incertain: ['envoyee', 'a_la_main'], envoyee: [], a_la_main: [] });
  assert.equal(MAX_ESSAIS, 3);
  assert.equal(TTL_HOURS, 24);
  assert.equal(RAISONS.question.reessai, true);
  assert.equal(RAISONS.captcha.reessai, false);
  assert.equal(RAISONS.site_compte.texte, 'ce site demande un compte');
  // A local fault of the sender: its own text, and a new attempt is allowed.
  assert.deepEqual(RAISONS.erreur_interne, { texte: "erreur interne de l'envoi", reessai: true });
});

test('an a_la_main for an internal error gives its raison and allows a new request', () => withRoot(null, (r) => {
  const doc = readEnvoisForWrite(r);
  ask(doc, 21, 1);
  setEnvoi(doc, 'req-21-1', { state: 'en_cours', at: AT });
  setEnvoi(doc, 'req-21-1', { state: 'a_la_main', code: 'erreur_interne', at: AT });
  assert.equal(doc.items[0].raison, "erreur interne de l'envoi");
  assert.equal(refusalFor(doc, 21), null);
}));

test('envois add, transitions and proof round-trip', () => withRoot(null, (r) => {
  assert.deepEqual(readEnvois(r), { schema: 1, items: [] });
  const doc = readEnvoisForWrite(r);
  assert.equal(ask(doc, 12, 1), 'added');
  assert.deepEqual(doc.items[0], { num: 12, request_id: 'req-12-1', asked_at: '2026-12-15T08:01:00Z', state: 'demande', code: null, raison: null, url: URL1, form_host: null, at: '2026-12-15T08:01:00Z', essai: 1, proof: { before: null, after: null } });
  assert.equal(openCount(doc), 1);
  setEnvoi(doc, 'req-12-1', { state: 'en_cours', form_host: 'exemple.test', at: AT });
  setProof(doc, 'req-12-1', { before: 'abcdefgh12345678', after: null });
  setEnvoi(doc, 'req-12-1', { state: 'incertain', at: AT });
  assert.equal(openCount(doc), 0);
  setProof(doc, 'req-12-1', { after: 'zzzzzzzz_-' });
  setEnvoi(doc, 'req-12-1', { state: 'envoyee', at: '2026-12-15T10:00:00Z' });
  writeEnvois(r, doc);
  assert.deepEqual(readdirSync(join(r, 'data')), ['envois.json']);
  const back = readEnvois(r);
  assert.deepEqual(back, doc);
  assert.equal(back.items[0].state, 'envoyee');
  assert.equal(back.items[0].form_host, 'exemple.test');
  assert.deepEqual(back.items[0].proof, { before: 'abcdefgh12345678', after: 'zzzzzzzz_-' });
  assert.equal(back.items[0].at, '2026-12-15T10:00:00Z');
  assert.equal(latestFor(back, 12).request_id, 'req-12-1');
  assert.equal(latestFor(back, 99), null);
  // raison with a label
  const d2 = readEnvoisForWrite(r);
  ask(d2, 13, 1);
  setEnvoi(d2, 'req-13-1', { state: 'en_cours', at: AT });
  setEnvoi(d2, 'req-13-1', { state: 'a_la_main', code: 'question', label: 'Permis B', at: AT });
  assert.equal(d2.items[1].code, 'question');
  assert.equal(d2.items[1].raison, 'question sans réponse sûre : Permis B');
}));

test('label is one line, 120 characters at most', () => {
  const doc = { schema: 1, items: [] };
  ask(doc, 1, 1);
  setEnvoi(doc, 'req-1-1', { state: 'a_la_main', code: 'case_interdite', label: `Ligne un\nligne deux ${'x'.repeat(200)}`, at: AT });
  const t = doc.items[0].raison;
  assert.ok(!/\n/.test(t));
  assert.ok(t.length <= 'case obligatoire non permise : '.length + 120);
});

test('transitions refused: no way back, nothing after envoyee or a_la_main', () => {
  const doc = { schema: 1, items: [] };
  ask(doc, 1, 1);
  assert.throws(() => setEnvoi(doc, 'req-1-1', { state: 'envoyee', at: AT }), (e) => e.code === 'TRANSITION');
  setEnvoi(doc, 'req-1-1', { state: 'en_cours', at: AT });
  assert.throws(() => setEnvoi(doc, 'req-1-1', { state: 'demande', at: AT }), (e) => e.code === 'TRANSITION');
  setEnvoi(doc, 'req-1-1', { state: 'incertain', at: AT });
  assert.throws(() => setEnvoi(doc, 'req-1-1', { state: 'en_cours', at: AT }), (e) => e.code === 'TRANSITION');
  assert.throws(() => setEnvoi(doc, 'req-1-1', { state: 'incertain', at: AT }), (e) => e.code === 'TRANSITION');
  setEnvoi(doc, 'req-1-1', { state: 'envoyee', at: AT });
  for (const s of ENVOI_STATES) assert.throws(() => setEnvoi(doc, 'req-1-1', { state: s, at: AT }), (e) => e.code === 'TRANSITION');
  ask(doc, 2, 1);
  setEnvoi(doc, 'req-2-1', { state: 'a_la_main', code: 'captcha', at: AT });
  for (const s of ENVOI_STATES) assert.throws(() => setEnvoi(doc, 'req-2-1', { state: s, at: AT }), (e) => e.code === 'TRANSITION');
  assert.throws(() => setEnvoi(doc, 'req-9-9', { state: 'en_cours', at: AT }), /req-9-9/);
  assert.throws(() => setEnvoi(doc, 'req-2-1', { state: 'bizarre', at: AT }));
});

test('addEnvoi refuses an open or sent entry and a fourth try, and a duplicate request_id is a no-op', () => {
  const doc = { schema: 1, items: [] };
  assert.equal(ask(doc, 5, 1), 'added');
  assert.equal(ask(doc, 5, 1), 'duplicate');
  assert.equal(doc.items.length, 1);
  for (const st of ['demande', 'en_cours']) {
    if (st === 'en_cours') setEnvoi(doc, 'req-5-1', { state: 'en_cours', at: AT });
    assert.throws(() => ask(doc, 5, 2), (e) => e.code === 'REFUSED' && e.message === 'envoi déjà demandé');
  }
  setEnvoi(doc, 'req-5-1', { state: 'incertain', at: AT });
  assert.throws(() => ask(doc, 5, 2), (e) => e.code === 'REFUSED' && e.message === 'envoi déjà demandé');
  setEnvoi(doc, 'req-5-1', { state: 'envoyee', at: AT });
  assert.throws(() => ask(doc, 5, 2), (e) => e.code === 'REFUSED' && e.message === 'déjà envoyée');
  assert.equal(ask(doc, 5, 1), 'duplicate');
  // three tries then a fourth
  for (let n = 1; n <= 3; n++) {
    assert.equal(ask(doc, 6, n), 'added');
    assert.equal(latestFor(doc, 6).essai, n);
    setEnvoi(doc, `req-6-${n}`, { state: 'a_la_main', code: 'delai', at: AT });
  }
  assert.equal(refusalFor(doc, 6), "plus d'essai possible");
  assert.throws(() => ask(doc, 6, 4), (e) => e.code === 'REFUSED' && e.message === "plus d'essai possible");
  assert.equal(refusalFor(doc, 77), null);
});

test('a_la_main with reessai allows a new entry, without reessai refuses with its raison', () => {
  const doc = { schema: 1, items: [] };
  ask(doc, 7, 1);
  setEnvoi(doc, 'req-7-1', { state: 'a_la_main', code: 'lettre', at: AT });
  assert.equal(refusalFor(doc, 7), null);
  assert.equal(ask(doc, 7, 2), 'added');
  assert.equal(latestFor(doc, 7).request_id, 'req-7-2');
  setEnvoi(doc, 'req-7-2', { state: 'a_la_main', code: 'captcha', at: AT });
  assert.equal(refusalFor(doc, 7), 'à envoyer toi-même : ce site refuse les envois automatiques');
  assert.throws(() => ask(doc, 7, 3), (e) => e.code === 'REFUSED' && e.message === 'à envoyer toi-même : ce site refuse les envois automatiques');
  ask(doc, 8, 1);
  setEnvoi(doc, 'req-8-1', { state: 'a_la_main', code: 'case_interdite', label: 'Newsletter', at: AT });
  assert.equal(refusalFor(doc, 8), 'à envoyer toi-même : case obligatoire non permise : Newsletter');
});

test('damaged envois.json is refused, never rewritten', () => {
  for (const c of ['{nope', '[]', '{"schema":2,"items":[]}', '{"schema":1,"items":{}}', 'null']) {
    withRoot(c, (r) => {
      assert.throws(() => readEnvois(r), undefined, c);
      assert.throws(() => readEnvoisForWrite(r), undefined, c);
      assert.equal(readFileSync(envoisPath(r), 'utf8'), c);
    });
  }
  const good = { num: 3, request_id: 'req-3-1', asked_at: '2026-12-15T08:00:00Z', state: 'demande', code: null, raison: null, url: URL1, form_host: null, at: '2026-12-15T08:00:00Z', essai: 1, proof: { before: null, after: null } };
  const bad = { ...good, request_id: 'req-4-1', num: undefined };
  const content = JSON.stringify({ schema: 1, items: [good, bad] });
  withRoot(content, (r) => {
    assert.deepEqual(readEnvois(r).items, [good]);
    assert.throws(() => readEnvoisForWrite(r), /req-4-1|#1/);
    assert.equal(readFileSync(envoisPath(r), 'utf8'), content);
    assert.deepEqual(readdirSync(join(r, 'data')), ['envois.json']);
  });
});

test('normalizeEnvoi rejects bad shapes', () => {
  const good = { num: 3, request_id: 'req-3-1', asked_at: '2026-12-15T08:00:00Z', state: 'demande', code: null, raison: null, url: URL1, form_host: null, at: '2026-12-15T08:00:00Z', essai: 1, proof: { before: null, after: null } };
  assert.deepEqual(normalizeEnvoi(good), good);
  for (const patch of [{ num: 0 }, { num: 1.5 }, { request_id: 'a b' }, { asked_at: '2026-12-15T08:00:00' }, { at: 'x' }, { state: 'x' }, { essai: 0 }, { essai: 4 }, { proof: { before: 'court', after: null } }, { proof: null }, { raison: 5 }, { url: null }, { form_host: 3 }]) {
    assert.equal(normalizeEnvoi({ ...good, ...patch }), null, JSON.stringify(patch));
  }
  assert.equal(normalizeEnvoi(null), null);
});
