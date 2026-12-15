import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../envoi.mjs';
import { readEnvois, writeEnvois, addEnvoi } from '../lib/envois.mjs';

const NOW = () => new Date('2026-12-15T10:00:00Z');
const URL1 = 'https://exemple.test/offre/1';

function withRoot(fn) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'envoi-cli-'));
    mkdirSync(join(root, 'data'));
    try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
  };
}
function seed(root, entries) {
  const doc = readEnvois(root);
  for (const [num, n, at, url = URL1] of entries) addEnvoi(doc, { num, request_id: `req-${num}-${n}`, asked_at: at, url });
  writeEnvois(root, doc);
}
const stateOf = (root, id) => readEnvois(root).items.find((x) => x.request_id === id);
const double = (res, calls = []) => async (args) => { calls.push(args); return typeof res === 'function' ? res(args) : res; };
const SIMPLE = { verdict: 'simple', code: null, label: null, ats: 'Teamtailor', form_host: 'exemple.test', fields: [{ key: 'q:prenom' }], signature: 'abc', prealable: null, screenshot: null };

test('start takes the oldest demande, one at a time', withRoot(async (root) => {
  seed(root, [[2, 1, '2026-12-15T08:05:00Z'], [1, 1, '2026-12-15T08:01:00Z']]);
  let r = await main(['start'], { root, now: NOW });
  assert.deepEqual([r.code, r.out], [0, { num: 1, request_id: 'req-1-1' }]);
  assert.equal(stateOf(root, 'req-1-1').state, 'en_cours');
  assert.equal(stateOf(root, 'req-2-1').state, 'demande');
  r = await main(['start'], { root, now: NOW });
  assert.equal(r.out.num, 2);
  r = await main(['start'], { root, now: NOW });
  assert.deepEqual(r.out, { num: null });
}));

test('inspect writes inspection.json; a non-simple verdict moves the entry to a_la_main with its raison', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z'], [2, 1, '2026-12-15T08:02:00Z']]);
  await main(['start'], { root, now: NOW });
  const out = join(root, 'out1');
  let r = await main(['inspect', '--num', '1', '--out', out], { root, now: NOW, inspect: double(SIMPLE) });
  assert.equal(r.code, 0);
  assert.equal(r.out.verdict, 'simple');
  assert.equal(r.out.form_host, 'exemple.test');
  assert.equal(r.out.inspection, join(out, 'inspection.json'));
  assert.equal(JSON.parse(readFileSync(r.out.inspection, 'utf8')).signature, 'abc');
  assert.equal(stateOf(root, 'req-1-1').state, 'en_cours');
  assert.equal(stateOf(root, 'req-1-1').form_host, 'exemple.test');

  await main(['start'], { root, now: NOW });
  const hard = { ...SIMPLE, verdict: 'a_la_main', code: 'question', label: 'Salaire exact', fields: [] };
  r = await main(['inspect', '--num', '2', '--out', join(root, 'out2')], { root, now: NOW, inspect: double(hard) });
  assert.equal(r.out.verdict, 'a_la_main');
  assert.equal(r.out.code, 'question');
  assert.equal(r.out.raison, 'question sans réponse sûre : Salaire exact');
  const it = stateOf(root, 'req-2-1');
  assert.deepEqual([it.state, it.code, it.raison], ['a_la_main', 'question', 'question sans réponse sûre : Salaire exact']);

  r = await main(['inspect', '--num', '3', '--out', out], { root, now: NOW, inspect: double(SIMPLE) });
  assert.equal(r.code, 3);
}));

test('an excluded site never opens the browser', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z', 'https://www.welcometothejungle.com/fr/companies/exemple/jobs/x']]);
  await main(['start'], { root, now: NOW });
  const calls = [];
  const r = await main(['inspect', '--num', '1', '--out', join(root, 'o')], { root, now: NOW, inspect: double(SIMPLE, calls) });
  assert.equal(calls.length, 0);
  assert.equal(r.out.verdict, 'a_la_main');
  assert.equal(r.out.code, 'site_compte');
  assert.equal(stateOf(root, 'req-1-1').raison, 'ce site demande un compte');
}));

test('inspect failure of the sender is erreur_interne, not a crash', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z']]);
  await main(['start'], { root, now: NOW });
  const r = await main(['inspect', '--num', '1', '--out', join(root, 'o')], { root, now: NOW, inspect: async () => { throw new Error('boom /secret/path'); } });
  assert.equal(r.out.code, 'erreur_interne');
  assert.ok(!JSON.stringify(r.out).includes('/secret'));
}));

test('reveal only after etape_prealable', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z']]);
  await main(['start'], { root, now: NOW });
  const out = join(root, 'o');
  const calls = [];
  const pre = { ...SIMPLE, verdict: 'etape_prealable', prealable: { kind: 'consentement', label: 'Je consens' }, fields: [] };
  await main(['inspect', '--num', '1', '--out', out], { root, now: NOW, inspect: double(pre) });
  const r = await main(['reveal', '--num', '1', '--out', out], { root, now: NOW, inspect: double(SIMPLE, calls) });
  assert.equal(r.code, 0);
  assert.equal(r.out.verdict, 'simple');
  assert.equal(calls[0].mode, 'reveal');
  assert.deepEqual(calls[0].prealable, { kind: 'consentement', label: 'Je consens' });
  // The last inspection is now simple: a second reveal is refused.
  const again = await main(['reveal', '--num', '1', '--out', out], { root, now: NOW, inspect: double(SIMPLE, calls) });
  assert.equal(again.code, 3);
  assert.equal(calls.length, 1);
  // No inspection at all.
  const none = await main(['reveal', '--num', '1', '--out', join(root, 'vide')], { root, now: NOW, inspect: double(SIMPLE, calls) });
  assert.equal(none.code, 3);
}));

test('expire moves demandes older than 24 hours, and only them', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-14T09:00:00Z'], [2, 1, '2026-12-14T11:00:00Z'], [3, 1, '2026-12-14T08:00:00Z']]);
  await main(['start'], { root, now: NOW }); // num 3, the oldest, is running
  const r = await main(['expire', '--now', '2026-12-15T10:00:00Z'], { root, now: NOW });
  assert.deepEqual(r.out, { expired: [1] });
  const it = stateOf(root, 'req-1-1');
  assert.deepEqual([it.state, it.code, it.raison], ['a_la_main', 'trop_ancienne', 'demande trop ancienne']);
  assert.equal(stateOf(root, 'req-2-1').state, 'demande');
  assert.equal(stateOf(root, 'req-3-1').state, 'en_cours');
  assert.equal((await main(['expire', '--now', 'demain'], { root, now: NOW })).code, 1);
}));

test('fail with an unknown code is refused', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z'], [2, 1, '2026-12-15T08:02:00Z']]);
  assert.equal((await main(['fail', '--num', '1', '--code', 'captcha'], { root, now: NOW })).code, 1);
  assert.equal(stateOf(root, 'req-1-1').state, 'demande');
  let r = await main(['fail', '--num', '1', '--code', 'verrou'], { root, now: NOW });
  assert.equal(r.code, 0);
  assert.equal(stateOf(root, 'req-1-1').code, 'verrou');
  await main(['start'], { root, now: NOW });
  r = await main(['fail', '--num', '2', '--code', 'quota'], { root, now: NOW });
  assert.equal(stateOf(root, 'req-2-1').state, 'a_la_main');
  // Nothing waiting any more.
  assert.equal((await main(['fail', '--num', '2', '--code', 'delai'], { root, now: NOW })).code, 3);
}));

test('list gives the latest entry per dossier, filtered by state', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z'], [2, 1, '2026-12-15T08:02:00Z']]);
  await main(['start'], { root, now: NOW });
  let r = await main(['list'], { root, now: NOW });
  assert.deepEqual(r.out.items.map((x) => x.num), [1, 2]);
  r = await main(['list', '--state', 'en_cours'], { root, now: NOW });
  assert.deepEqual(r.out.items.map((x) => x.num), [1]);
  assert.equal((await main(['list', '--state', 'nimporte'], { root, now: NOW })).code, 1);
}));

test('sources lists the sources of a dossier', withRoot(async (root) => {
  const r = await main(['sources', '--num', '1'], { root, now: NOW });
  assert.equal(r.code, 0);
  assert.equal(r.out.num, 1);
  assert.ok(Array.isArray(r.out.sources));
}));

test('proof records two asset ids and refuses a third or a bad id', withRoot(async (root) => {
  seed(root, [[1, 1, '2026-12-15T08:01:00Z']]);
  const up = (name, assets) => { const f = join(root, name); writeFileSync(f, JSON.stringify({ assets })); return f; };
  const png = (id) => ({ opaque_id: id, content_type: 'image/png' });
  let r = await main(['proof', '--num', '1', '--upload', up('a.json', [png('avant-12345'), png('apres-12345')])], { root, now: NOW });
  assert.equal(r.code, 0);
  assert.deepEqual(stateOf(root, 'req-1-1').proof, { before: 'avant-12345', after: 'apres-12345' });
  for (const [name, assets] of [['t.json', [png('aaaaaaaa'), png('bbbbbbbb'), png('cccccccc')]], ['u.json', [png('aaaaaaaa')]], ['b.json', [png('aaaaaaaa'), png('mauvais id!')]], ['c.json', [png('aaaaaaaa'), { opaque_id: 'bbbbbbbb', content_type: 'text/html' }]]]) {
    r = await main(['proof', '--num', '1', '--upload', up(name, assets)], { root, now: NOW });
    assert.equal(r.code, 3, name);
  }
  assert.deepEqual(stateOf(root, 'req-1-1').proof, { before: 'avant-12345', after: 'apres-12345' });
  assert.equal((await main(['proof', '--num', '9', '--upload', up('d.json', [png('aaaaaaaa'), png('bbbbbbbb')])], { root, now: NOW })).code, 3);
}));

test('bad arguments are a usage error', withRoot(async (root) => {
  for (const argv of [[], ['nope'], ['inspect', '--num', '0', '--out', 'x'], ['inspect', '--num', '1.5', '--out', 'x'], ['inspect', '--num', '1'], ['start', '--num', '1'], ['inspect', '--num', '1', '--num', '2', '--out', 'x']]) {
    assert.equal((await main(argv, { root, now: NOW })).code, 1, argv.join(' '));
  }
}));

test('unreadable envois.json: exit 1 and the file untouched', withRoot(async (root) => {
  const file = join(root, 'data', 'envois.json');
  writeFileSync(file, '{ not json');
  for (const argv of [['start'], ['expire'], ['list'], ['fail', '--num', '1', '--code', 'quota']]) {
    const r = await main(argv, { root, now: NOW });
    assert.equal(r.code, 1);
  }
  assert.equal(readFileSync(file, 'utf8'), '{ not json');
  assert.ok(!existsSync(join(root, 'data', 'envois.json.tmp')));
}));
