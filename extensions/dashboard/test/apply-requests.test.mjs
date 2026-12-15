import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, statSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { FIXTURE_ROOT } from './helpers.mjs';
import { validateDossier } from '../../agents/lib/dossiers.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'apply-requests.mjs');
let tmp;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dash-apply-'));
  cpSync(FIXTURE_ROOT, join(tmp, 'root'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const root = () => join(tmp, 'root');
const readTracker = () => readFileSync(join(root(), 'data/applications.md'), 'utf8');
const readStatusLog = () => readFileSync(join(root(), 'data/status-log.tsv'), 'utf8');
const row3 = () => readTracker().split('\n').find((x) => /^\|\s*3\s*\|/.test(x));

// `requests` is an array (legacy shape) or a string (written verbatim, e.g. the db_query line format).
function run(requests, extra = [], env = {}) {
  const input = join(tmp, 'in.json');
  writeFileSync(input, typeof requests === 'string' ? requests : JSON.stringify(requests));
  const out = execFileSync(process.execPath, [CLI, '--in', input, ...extra], {
    env: { ...process.env, CAREER_OPS_ROOT: root(), ...env },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}
const req = (id, data) => ({ id, data: { created_at: '2026-11-26T18:00:00Z', state: 'pending', ...data } });
const st = (id, ref, from_status, to_status, extra = {}) => req(id, { type: 'status', ref, from_status, to_status, ...extra });
// The db_query / db_list tool output: a summary object, then one {id, data, version, updatedAt} per line.
const lines = (entries) => [JSON.stringify({ collection: 'requests', count: entries.length }),
  ...entries.map((e, i) => JSON.stringify({ version: i + 7, updatedAt: '2026-11-26T18:00:01Z', ...e }))].join('\n') + '\n';

test('valid status request is applied with the request date', () => {
  const res = run([st('r1', 3, 'Applied', 'Interview')]);
  assert.equal(res.results[0].state, 'applied');
  assert.equal(res.results[0].reason, null);
  assert.ok(res.results[0].applied_at);
  assert.match(readTracker(), /\|\s*3\s*\|.*\|\s*Interview\s*\|/);
  assert.match(readStatusLog(), /^3\t2026-11-26\t/m);
});

test('invalid requests are rejected without writing', () => {
  const before = readTracker();
  const { results } = run([
    st('a', 3, 'Applied', 'Hacked'),
    st('b', 999, 'Applied', 'Applied'),
    req('c', { type: 'note', ref: 3, note: 'x\u0007' }),
  ]);
  assert.deepEqual(results.map((r) => r.state), ['rejected', 'rejected', 'rejected']);
  assert.ok(results.every((r) => r.reason && r.applied_at === null));
  assert.equal(readTracker(), before);
});

test('malformed entries, bad dates and long notes are rejected; non-pending and state-less ignored', () => {
  const before = readTracker();
  const { results } = run([
    { id: 'm1' },
    { id: 'm2', data: 'nope' },
    st('m3', 3.5, 'Applied', 'Applied'),
    st('m4', 3, 'Applied', 'Applied', { created_at: 'not a date' }),
    req('m5', { type: 'note', ref: 3, note: 'x'.repeat(501) }),
    req('m6', { type: 'bogus', ref: 3 }),
    req('m7', { type: ['why'], ref: 1, text: 'x' }),
    st('done', 3, 'Applied', 'Interview', { state: 'applied' }),
    { id: 'nostate', data: { type: 'status', ref: 3, from_status: 'Applied', to_status: 'Interview', created_at: '2026-11-26T18:00:00Z' } },
  ]);
  assert.deepEqual(results.map((r) => r.id).sort(), ['m3', 'm4', 'm5', 'm6', 'm7']);
  assert.ok(results.every((r) => r.state === 'rejected' && r.reason));
  assert.equal(readTracker(), before);
});

test('--dry-run writes nothing and emits no ops', () => {
  const t = readTracker(), l = readStatusLog();
  const res = run(lines([st('r1', 3, 'Applied', 'Interview')]), ['--dry-run']);
  assert.equal(res.results[0].state, 'would_apply');
  assert.deepEqual(res.ops, []);
  assert.deepEqual(res.batches, []);
  assert.equal(readTracker(), t);
  assert.equal(readStatusLog(), l);
});

test('note-only request appends the note and keeps the status', () => {
  const { results } = run([req('n1', { type: 'note', ref: 3, note: '--looks like a flag' })]);
  assert.equal(results[0].state, 'applied');
  assert.match(row3(), /\|\s*Applied\s*\|/);
  assert.match(row3(), /--looks like a flag/);
});

// ---- I1: order and stale-status guard ----
test('two status requests on one row apply in created_at order, whatever the input order', () => {
  const a = st('ffff-a', 3, 'Applied', 'Interview', { created_at: '2026-11-26T18:00:00Z' });
  const b = st('0000-b', 3, 'Interview', 'Offer', { created_at: '2026-11-26T18:05:00Z' });
  const { results } = run([b, a]);
  assert.deepEqual(results.map((r) => [r.id, r.state]), [['ffff-a', 'applied'], ['0000-b', 'applied']]);
  assert.match(row3(), /\|\s*Offer\s*\|/);
  const log = readStatusLog().split('\n').filter((x) => x.startsWith('3\t2026-11-26'));
  assert.deepEqual(log.map((x) => x.split('\t').slice(2, 4).join('>')), ['Applied>Interview', 'Interview>Offer']);
});

test('same created_at: the id breaks the tie', () => {
  const a = st('a1', 3, 'Applied', 'Interview');
  const b = st('b2', 3, 'Interview', 'Offer');
  const { results } = run([b, a]);
  assert.deepEqual(results.map((r) => r.id), ['a1', 'b2']);
  assert.match(row3(), /\|\s*Offer\s*\|/);
});

test('a request whose from_status no longer matches is rejected without writing', () => {
  const t = readTracker(), l = readStatusLog();
  const { results } = run([st('old', 3, 'Responded', 'Interview')]);
  assert.equal(results[0].state, 'rejected');
  assert.match(results[0].reason, /Applied/);
  assert.equal(results[0].from_status_seen, 'Applied');
  assert.equal(readTracker(), t);
  assert.equal(readStatusLog(), l);
});

test('a re-applied older request cannot undo a newer change', () => {
  run([st('a', 3, 'Applied', 'Interview', { created_at: '2026-11-26T18:00:00Z' }), st('b', 3, 'Interview', 'Offer', { created_at: '2026-11-26T18:05:00Z' })]);
  const t = readTracker();
  const { results } = run([st('a', 3, 'Applied', 'Interview', { created_at: '2026-11-26T18:00:00Z' })]);
  assert.equal(results[0].state, 'rejected');
  assert.equal(readTracker(), t);
});

test('a status request without from_status is rejected with a clear reason', () => {
  const t = readTracker();
  const { results } = run([req('nf', { type: 'status', ref: 3, to_status: 'Interview' })]);
  assert.equal(results[0].state, 'rejected');
  assert.match(results[0].reason, /from_status/);
  const bad = run([st('nf2', 3, 'Bogus', 'Interview')]).results[0];
  assert.equal(bad.state, 'rejected');
  assert.match(bad.reason, /from_status/);
  assert.equal(readTracker(), t);
});

// ---- I2: db_query line format in, db_write ops out ----
test('line-format input: summary ignored, merge ops carry ifVersion and the result fields only', () => {
  const text = 'Résultat de la requête :\n' + lines([
    st('r1', 3, 'Applied', 'Interview'),
    st('done', 4, 'Applied', 'Offer', { state: 'applied' }),
    req('bad', { type: 'bogus', ref: 3 }),
  ]);
  const res = run(text);
  assert.deepEqual(res.results.map((r) => [r.id, r.state]), [['bad', 'rejected'], ['r1', 'applied']]); // same created_at: id order
  assert.equal(res.batches.length, 1);
  assert.deepEqual(res.batches[0], res.ops);
  const byPath = Object.fromEntries(res.ops.map((o) => [o.path, o]));
  assert.deepEqual(Object.keys(byPath).sort(), ['requests/bad', 'requests/r1']);
  const op = byPath['requests/r1'];
  assert.equal(op.op, 'merge');
  assert.equal(op.ifVersion, 7);
  assert.deepEqual(Object.keys(op.data).sort(), ['applied_at', 'from_status_seen', 'reason', 'state']);
  assert.equal(op.data.state, 'applied');
  assert.equal(op.data.from_status_seen, 'Applied');
  assert.equal(byPath['requests/bad'].ifVersion, 9);
  assert.deepEqual(Object.keys(byPath['requests/bad'].data).sort(), ['applied_at', 'reason', 'state']);
  assert.match(row3(), /\|\s*Interview\s*\|/);
});

test('more than 50 results are split into batches of at most 50 ops', () => {
  const many = Array.from({ length: 61 }, (_, i) => req(`x${String(i).padStart(2, '0')}`, { type: 'bogus', ref: 3 }));
  const res = run(lines(many));
  assert.equal(res.results.length, 61);
  assert.deepEqual(res.batches.map((b) => b.length), [50, 11]);
  assert.deepEqual(res.batches.flat(), res.ops);
});

// ---- M2: the request date is the Paris calendar day ----
test('--on is the Europe/Paris day of created_at (23:30 UTC is already the next day)', () => {
  const { results } = run([st('late', 3, 'Applied', 'Interview', { created_at: '2026-03-14T23:30:00Z' })], [], { TZ: 'UTC' });
  assert.equal(results[0].state, 'applied');
  assert.match(readStatusLog(), /^3\t2026-03-15\t/m);
});

test('a request made just now is not "in the future" for set-status, whatever TZ the caller runs in', () => {
  const now = new Date().toISOString();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(now));
  const { results } = run([st('now', 3, 'Applied', 'Interview', { created_at: now })], [], { TZ: 'Etc/GMT+12' });
  assert.equal(results[0].state, 'applied', results[0].reason);
  assert.match(readStatusLog(), new RegExp(`^3\\t${day}\\t`, 'm'));
});

// ---- contract: the exact body the page writes is accepted ----
// `calls(CapData)` makes the requests; returns every body the page wrote, in order.
async function pageBodies(calls = async (CapData) => {
  await CapData.requestStatus(3, 'Interview');
  await CapData.requestNote(3, 'Relancer\nvendredi');
}) {
  const written = [];
  const store = {
    'snapshot/meta': { schema: 1, generation: 'g', generated_at: '2026-11-26T10:00:00Z', companies: [], parts: ['snapshot/apps-g-0'] },
    'snapshot/apps-g-0': { generation: 'g', items: [{ num: 3, company: 'Cobalt SAS', status: 'Applied' }] },
  };
  const qs = (prefix) => ({ docs: Object.entries(store).filter(([k]) => k.startsWith(prefix + '/')).map(([k, v]) => ({ id: k.split('/')[1], data: () => v })), metadata: { fromCache: false } });
  const db = {
    collection: (name) => ({
      onSnapshot: (next) => { Promise.resolve().then(() => next(qs(name))); return () => {}; },
      doc: (id) => ({ set: async (body) => { written.push({ id, body: JSON.parse(JSON.stringify(body)) }); } }),
    }),
    doc: () => ({ onSnapshot: (next) => { Promise.resolve().then(() => next({ exists: false, data: () => undefined })); return () => {}; } }),
  };
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, crypto: globalThis.crypto, TextEncoder, claude: { use: async () => db } });
  vm.runInContext(readFileSync(join(HERE, '..', 'page', 'js', 'data.js'), 'utf8'), ctx);
  const CapData = ctx.CapData;
  CapData.start(() => {});
  await new Promise((r) => setTimeout(r, 20));
  await calls(CapData);
  CapData.stop();
  return written;
}

test('contract: the bodies CapData.requestStatus / requestNote write are accepted by apply-requests', async () => {
  const written = await pageBodies();
  assert.equal(written.length, 2);
  assert.equal(written[0].body.from_status, 'Applied');
  const res = run(lines(written.map((w) => ({ id: w.id, data: w.body }))));
  assert.deepEqual(res.results.map((r) => r.state), ['applied', 'applied'], JSON.stringify(res.results));
  assert.match(row3(), /\|\s*Interview\s*\|/);
  assert.match(row3(), /Relancer vendredi/);
});

// ---- why / retouche: the dossier store only, never the tracker ----
const dossiersFile = () => join(root(), 'data/dossiers.json');
const readStore = () => JSON.parse(readFileSync(dossiersFile(), 'utf8'));
const why = (id, ref, text, extra = {}) => req(id, { type: 'why', ref, text, ...extra });
const retouche = (id, ref, text, extra = {}) => req(id, { type: 'retouche', ref, text, ...extra });

test('the dossiers fixture matches the Dossier contract', () => {
  const store = readStore();
  assert.equal(store.schema, 1);
  for (const [num, d] of Object.entries(store.dossiers)) assert.equal(validateDossier(d), null, `dossier ${num}`);
});

test('a why request sets letter.why in dossiers.json, without set-status', () => {
  const trackerMtime = statSync(join(root(), 'data/applications.md')).mtimeMs;
  const t = readTracker(), l = readStatusLog();
  const { results, ops } = run([why('w1', 1, '  Leur   produit sert les équipes terrain.  ', { created_at: '2026-11-26T19:00:00Z' })]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  assert.equal(results[0].reason, null);
  assert.ok(results[0].applied_at);
  const d = readStore().dossiers['1'];
  assert.equal(d.letter.why, 'Leur produit sert les équipes terrain.');
  assert.equal(d.letter.why_at, '2026-11-26T19:00:00Z');
  assert.equal(d.state, 'pret');
  assert.equal(validateDossier(d), null);
  assert.equal(statSync(join(root(), 'data/applications.md')).mtimeMs, trackerMtime);
  assert.equal(readTracker(), t);
  assert.equal(readStatusLog(), l);
  assert.deepEqual(Object.keys(ops[0].data).sort(), ['applied_at', 'reason', 'state']);
});

test('why / retouche texts with a line break, over 500 characters, a control character or empty are rejected', () => {
  const before = readFileSync(dossiersFile(), 'utf8');
  const { results } = run([
    why('t1', 1, 'Première ligne\nseconde ligne'),
    why('t2', 1, 'x'.repeat(501)),
    retouche('t3', 1, 'Ajouter\u0007 un chiffre'),
    retouche('t4', 1, '   '),
    why('t5', 1, ''),
    why('t6', 1, 42),
    retouche('t7', 1, undefined),
  ]);
  assert.deepEqual(results.map((r) => [r.id, r.state]), ['t1', 't2', 't3', 't4', 't5', 't6', 't7'].map((id) => [id, 'rejected']));
  assert.ok(results.every((r) => typeof r.reason === 'string' && r.reason && r.applied_at === null), JSON.stringify(results));
  assert.match(results[0].reason, /control/);
  assert.match(results[1].reason, /500/);
  assert.equal(readFileSync(dossiersFile(), 'utf8'), before);
});

test('a why / retouche request for an application without a dossier is rejected', () => {
  const before = readFileSync(dossiersFile(), 'utf8');
  const { results } = run([why('nd1', 2, 'Une bonne raison.'), retouche('nd2', 3, 'Raccourcir le message.')]);
  assert.deepEqual(results.map((r) => [r.state, r.reason]), [
    ['rejected', 'no dossier for this application'],
    ['rejected', 'no dossier for this application'],
  ]);
  assert.equal(readFileSync(dossiersFile(), 'utf8'), before);
});

test('no dossiers.json at all: the request is rejected, nothing is created', () => {
  rmSync(dossiersFile());
  const { results } = run([why('nf', 1, 'Une bonne raison.')]);
  assert.equal(results[0].state, 'rejected');
  assert.equal(results[0].reason, 'no dossier for this application');
  assert.equal(existsSync(dossiersFile()), false);
});

test('a retouche request appends the entry and sends the dossier back to a_refaire', () => {
  const { results } = run([retouche('rt1', 6, 'Mettre la roadmap en avant.', { created_at: '2026-11-26T20:15:00Z' })]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  const store = readStore();
  const d = store.dossiers['6'];
  assert.equal(d.state, 'a_refaire');
  assert.deepEqual(d.retouches, [{ text: 'Mettre la roadmap en avant.', at: '2026-11-26T20:15:00Z', done_at: null }]);
  assert.equal(validateDossier(d), null);
  assert.equal(store.dossiers['1'].state, 'pret'); // the other dossier is untouched
});

test('mixed batch: created_at order, one write of the store, status still through set-status', () => {
  const { results } = run([
    retouche('m-b', 1, 'Second ajout.', { created_at: '2026-11-26T18:02:00Z' }),
    st('m-s', 3, 'Applied', 'Interview', { created_at: '2026-11-26T18:01:00Z' }),
    retouche('m-a', 1, 'Premier ajout.', { created_at: '2026-11-26T18:00:00Z' }),
    why('m-w', 1, 'Raison.', { created_at: '2026-11-26T18:03:00Z' }),
    why('m-x', 2, 'Sans dossier.', { created_at: '2026-11-26T18:04:00Z' }),
  ]);
  assert.deepEqual(results.map((r) => [r.id, r.state]), [
    ['m-a', 'applied'], ['m-s', 'applied'], ['m-b', 'applied'], ['m-w', 'applied'], ['m-x', 'rejected'],
  ]);
  const d = readStore().dossiers['1'];
  assert.deepEqual(d.retouches.map((r) => r.text), ['Premier ajout.', 'Second ajout.']);
  assert.equal(d.letter.why, 'Raison.');
  assert.equal(d.state, 'a_refaire');
  assert.match(row3(), /\|\s*Interview\s*\|/);
  const leftovers = readdirSync(join(root(), 'data')).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('--dry-run: why / retouche give would_apply and write nothing', () => {
  const before = readFileSync(dossiersFile(), 'utf8');
  const res = run([why('d1', 1, 'Une bonne raison.'), retouche('d2', 6, 'Raccourcir.'), why('d3', 2, 'Sans dossier.')], ['--dry-run']);
  assert.deepEqual(res.results.map((r) => [r.id, r.state]), [['d1', 'would_apply'], ['d2', 'would_apply'], ['d3', 'rejected']]);
  assert.ok(res.results.slice(0, 2).every((r) => r.reason === null && r.applied_at === null));
  assert.deepEqual(res.ops, []);
  assert.equal(readFileSync(dossiersFile(), 'utf8'), before);
});

test('an unreadable dossiers.json rejects the why / retouche requests and is left as is', () => {
  writeFileSync(dossiersFile(), '{ not json');
  const { results } = run([why('u1', 1, 'Une bonne raison.'), st('u2', 3, 'Applied', 'Interview')]);
  assert.equal(results.find((r) => r.id === 'u1').state, 'rejected');
  assert.match(results.find((r) => r.id === 'u1').reason, /dossiers\.json/);
  assert.equal(results.find((r) => r.id === 'u2').state, 'applied');
  assert.equal(readFileSync(dossiersFile(), 'utf8'), '{ not json');
});

// Contract with the page: the exact objects CapData.requestWhy / requestRetouche write ({type, ref, text, created_at,
// state: 'pending'}, the text typed with line breaks), read back through db_query.
test('contract: the why / retouche bodies CapData.requestWhy / requestRetouche write are accepted by apply-requests', async () => {
  const written = await pageBodies(async (CapData) => {
    await CapData.requestWhy(1, 'Leur produit\nsert les équipes terrain.');
    await new Promise((r) => setTimeout(r, 5)); // distinct created_at: the run applies requests in created_at order
    await CapData.requestRetouche(1, '  Ajouter un chiffre\r\nclé.  ');
  });
  assert.deepEqual(written.map((w) => [w.body.type, w.body.text]), [['why', 'Leur produit sert les équipes terrain.'], ['retouche', 'Ajouter un chiffre clé.']]);
  assert.deepEqual(Object.keys(written[0].body).sort(), ['created_at', 'ref', 'state', 'text', 'type']);
  const res = run(lines(written.map((w) => ({ id: w.id, data: w.body }))));
  assert.deepEqual(res.results.map((r) => [r.id, r.state]), written.map((w) => [w.id, 'applied']), JSON.stringify(res.results));
  assert.deepEqual(res.ops.map((o) => [o.path, o.ifVersion]), [[`requests/${written[0].id}`, 7], [`requests/${written[1].id}`, 8]]);
  const d = readStore().dossiers['1'];
  assert.equal(d.letter.why, 'Leur produit sert les équipes terrain.');
  assert.equal(d.retouches.at(-1).text, 'Ajouter un chiffre clé.');
  assert.equal(d.state, 'a_refaire');
});

// final wave F7: a dossier store that cannot be written turns this run's why / retouche results into rejections
test('a throwing dossier writer rejects the why / retouche results; status results stay applied', async () => {
  const { applyRequests } = await import('../apply-requests.mjs');
  const saved = { root: process.env.CAREER_OPS_ROOT, data: process.env.CAREER_OPS_DATA_DIR, tracker: process.env.CAREER_OPS_TRACKER };
  process.env.CAREER_OPS_ROOT = root();
  delete process.env.CAREER_OPS_DATA_DIR;
  delete process.env.CAREER_OPS_TRACKER;
  const before = readFileSync(join(root(), 'data/dossiers.json'), 'utf8');
  let calls = 0;
  const writeStore = () => { calls++; throw new Error('disk full'); };
  try {
    const out = await applyRequests([
      why('f-w', 1, 'Raison.', { created_at: '2026-11-26T18:00:00Z' }),
      st('f-s', 3, 'Applied', 'Interview', { created_at: '2026-11-26T18:01:00Z' }),
      retouche('f-r', 6, 'Mettre la roadmap en avant.', { created_at: '2026-11-26T18:02:00Z' }),
    ], { writeStore });
    const byId = Object.fromEntries(out.map((a) => [a.result.id, a.result]));
    assert.equal(calls, 1, 'the store is written once, at the end');
    assert.equal(byId['f-s'].state, 'applied', byId['f-s'].reason);
    assert.ok(byId['f-s'].applied_at);
    for (const id of ['f-w', 'f-r']) {
      assert.equal(byId[id].state, 'rejected');
      assert.equal(byId[id].applied_at, null);
      assert.match(byId[id].reason, /cannot write data\/dossiers\.json: disk full/);
    }
    assert.match(row3(), /\|\s*Interview\s*\|/);
    assert.equal(readFileSync(join(root(), 'data/dossiers.json'), 'utf8'), before);
  } finally {
    for (const [k, v] of [['CAREER_OPS_ROOT', saved.root], ['CAREER_OPS_DATA_DIR', saved.data], ['CAREER_OPS_TRACKER', saved.tracker]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

// ---- valider / devalider: « Valider pour envoi » and its undo, in the dossier store only ----
// prepared_at: the dossier the page showed (the fixture's, unless the test says otherwise)
const PREPARED = { 1: '2026-11-21T07:52:00Z', 6: '2026-11-19T07:55:00Z' };
const valider = (id, ref, extra = {}) => req(id, { type: 'valider', ref, prepared_at: PREPARED[ref] ?? '2026-11-21T07:52:00Z', ...extra });
const devalider = (id, ref, extra = {}) => req(id, { type: 'devalider', ref, ...extra });

test('a valider request sets validated_at = created_at on a ready dossier, without set-status', () => {
  const t = readTracker(), l = readStatusLog();
  const { results, ops } = run([valider('v1', 1, { created_at: '2026-11-28T08:30:00Z' })]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  assert.equal(results[0].reason, null);
  assert.ok(results[0].applied_at);
  const store = readStore();
  assert.equal(store.dossiers['1'].validated_at, '2026-11-28T08:30:00Z');
  assert.equal(store.dossiers['1'].state, 'pret');
  assert.equal(validateDossier(store.dossiers['1']), null);
  assert.equal(store.dossiers['6'].validated_at, undefined, 'the other dossier is untouched');
  assert.equal(readTracker(), t);
  assert.equal(readStatusLog(), l);
  assert.deepEqual(Object.keys(ops[0].data).sort(), ['applied_at', 'reason', 'state']);
});

test('a valider request is refused for a dossier that is not ready, or an application without a dossier', () => {
  const before = readFileSync(dossiersFile(), 'utf8');
  const { results } = run([valider('nr', 6), valider('nd', 2), valider('bad', 0), req('typ', { type: 'Valider', ref: 1 }),
    valider('stale', 1, { prepared_at: '2026-11-20T07:52:00Z' }), valider('nop', 1, { prepared_at: undefined }), valider('np2', 1, { prepared_at: 'hier' })]);
  assert.deepEqual(results.map((r) => [r.id, r.state, r.reason]), [
    ['bad', 'rejected', 'ref must be a positive integer'],
    ['nd', 'rejected', 'no dossier for this application'],
    ['nop', 'rejected', 'prepared_at must be the ISO date of the dossier the page showed'],
    ['np2', 'rejected', 'prepared_at must be the ISO date of the dossier the page showed'],
    ['nr', 'rejected', 'dossier not ready'],
    ['stale', 'rejected', 'dossier changed since you looked at it'],
    ['typ', 'rejected', 'unknown request type'],
  ]);
  assert.equal(readFileSync(dossiersFile(), 'utf8'), before);
});

test('a devalider request sets validated_at back to null', () => {
  run([valider('v1', 1, { created_at: '2026-11-28T08:30:00Z' })]);
  const { results } = run([devalider('u1', 1, { created_at: '2026-11-28T09:00:00Z' })]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  const d = readStore().dossiers['1'];
  assert.equal(d.validated_at, null);
  assert.equal(d.state, 'pret');
  assert.equal(validateDossier(d), null);
  assert.deepEqual(run([devalider('u2', 2)]).results.map((r) => [r.state, r.reason]), [['rejected', 'no dossier for this application']]);
});

test('one run: valider then retouche leaves the dossier unvalidated; retouche then valider refuses the validation', () => {
  const { results } = run([
    retouche('o-r', 1, 'Raccourcir le message.', { created_at: '2026-11-28T08:01:00Z' }),
    valider('o-v', 1, { created_at: '2026-11-28T08:00:00Z' }),
  ]);
  assert.deepEqual(results.map((r) => [r.id, r.state]), [['o-v', 'applied'], ['o-r', 'applied']]);
  let d = readStore().dossiers['1'];
  assert.deepEqual([d.state, d.validated_at], ['a_refaire', null]);
  const again = run([valider('o-v2', 1, { created_at: '2026-11-28T08:02:00Z' })]).results[0];
  assert.deepEqual([again.state, again.reason], ['rejected', 'dossier not ready']);
  d = readStore().dossiers['1'];
  assert.equal(d.validated_at, null);
  const leftovers = readdirSync(join(root(), 'data')).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('--dry-run: valider / devalider give would_apply and write nothing', () => {
  const before = readFileSync(dossiersFile(), 'utf8');
  const res = run([valider('d1', 1), devalider('d2', 1, { created_at: '2026-11-26T18:01:00Z' }), valider('d3', 6, { created_at: '2026-11-26T18:02:00Z' })], ['--dry-run']);
  assert.deepEqual(res.results.map((r) => [r.id, r.state, r.reason]), [['d1', 'would_apply', null], ['d2', 'would_apply', null], ['d3', 'rejected', 'dossier not ready']]);
  assert.deepEqual(res.ops, []);
  assert.equal(readFileSync(dossiersFile(), 'utf8'), before);
});

// Contract with the page: the exact objects CapData.requestValidate / requestUnvalidate write ({type, ref, created_at,
// state: 'pending'}, no text), read back through db_query.
test('contract: the valider / devalider bodies CapData.requestValidate / requestUnvalidate write are accepted by apply-requests', async () => {
  const written = await pageBodies(async (CapData) => {
    await CapData.requestValidate(1, '2026-11-21T07:52:00Z');
    await CapData.requestUnvalidate(1);
    await CapData.requestValidate(1, '2026-11-21T07:52:00Z');
    await CapData.requestValidate(1, '2026-11-20T07:00:00Z'); // the page showed an older version of the dossier
  });
  assert.deepEqual(written.map((w) => w.body.type), ['valider', 'devalider', 'valider', 'valider']);
  assert.deepEqual(Object.keys(written[0].body).sort(), ['created_at', 'prepared_at', 'ref', 'state', 'type']);
  assert.deepEqual(Object.keys(written[1].body).sort(), ['created_at', 'ref', 'state', 'type']);
  assert.equal(written[0].body.prepared_at, '2026-11-21T07:52:00Z');
  const stamps = written.map((w) => w.body.created_at);
  assert.ok(stamps[0] < stamps[1] && stamps[1] < stamps[2] && stamps[2] < stamps[3], `strictly increasing created_at: ${stamps}`);
  const res = run(lines(written.map((w) => ({ id: w.id, data: w.body }))));
  assert.deepEqual(res.results.map((r) => [r.id, r.state, r.reason]), [...written.slice(0, 3).map((w) => [w.id, 'applied', null]),
    [written[3].id, 'rejected', 'dossier changed since you looked at it']], JSON.stringify(res.results));
  assert.equal(readStore().dossiers['1'].validated_at, stamps[2]);
});

// ---- contacte / preparer / relance, and the purge of closed rows ----
const followupsFile = () => join(root(), 'data/follow-ups.md');
const prepFile = () => join(root(), 'data/prep-requests.json');
const readPrep = () => JSON.parse(readFileSync(prepFile(), 'utf8'));
const contacte = (id, ref, extra = {}) => req(id, { type: 'contacte', ref, ...extra });
const preparer = (id, ref, extra = {}) => req(id, { type: 'preparer', ref, ...extra });
const relance = (id, ref, extra = {}) => req(id, { type: 'relance', ref, ...extra });
// Row 4 (Delta Labs) becomes Evaluated, with no dossier: the only row « Préparer le dossier » accepts.
// It links the evaluation report of the fixture (High Confidence legitimacy, employer URL), so select-for-prep would take it.
const evaluateRow4 = () => writeFileSync(join(root(), 'data/applications.md'), readTracker()
  .replace(/(\| 4 \|.*?\|)\s*Applied\s*\|/, '$1 Evaluated |')
  .replace(/(\| 4 \|[^\n]*?)\| ❌ \| — \|/, '$1| ❌ | [1](reports/001-acme-pm.md) |'));
const setContact = (num, contact) => {
  const s = readStore();
  s.dossiers[num].contact = contact;
  writeFileSync(dossiersFile(), JSON.stringify(s, null, 2));
};
const CONTACT = { name: 'Alex Exemple', title: null, profile_url: null, search_url: 'https://www.linkedin.com/search/results/people/?keywords=x', source_url: null, found_at: null, note: '', message: '', contacted_at: null };

test('contacte sets contact.contacted_at to created_at and keeps the first date', () => {
  const { results } = run([contacte('c1', 1, { created_at: '2026-11-27T09:00:00Z' }), contacte('c2', 1, { created_at: '2026-11-27T09:05:00Z' })]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'applied']);
  assert.equal(readStore().dossiers['1'].contact.contacted_at, '2026-11-27T09:00:00Z');
});

test('contacte without a contact, or without a dossier, is rejected', () => {
  const before = readFileSync(dossiersFile(), 'utf8');
  const { results } = run([contacte('c1', 6), contacte('c2', 2)]);
  assert.equal(results[0].reason, 'no contact for this dossier');
  assert.equal(results[1].reason, 'no dossier for this application');
  assert.equal(readFileSync(dossiersFile(), 'utf8'), before);
});

test('preparer writes the registry; a second request keeps the first date and both are applied', () => {
  evaluateRow4();
  const { results } = run([preparer('p1', 4, { created_at: '2026-11-27T09:00:00Z' }), preparer('p2', 4, { created_at: '2026-11-27T09:00:01Z' })]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'applied']);
  assert.deepEqual(readPrep().items['4'], { requested_at: '2026-11-27T09:00:00Z' });
  assert.deepEqual(readPrep().items['1'], { requested_at: '2026-11-26T08:15:00Z' });
  const again = run([preparer('p3', 4, { created_at: '2026-11-28T09:00:00Z' })]);
  assert.equal(again.results[0].state, 'applied');
  assert.equal(readPrep().items['4'].requested_at, '2026-11-27T09:00:00Z');
  assert.match(readTracker(), /\| 4 \|.*Evaluated/);
});

test('preparer is rejected for a row that is not Evaluated and for an already prepared dossier', () => {
  const before = existsSync(prepFile()) ? readFileSync(prepFile(), 'utf8') : null;
  const { results } = run([preparer('p1', 3), preparer('p2', 1), preparer('p3', 999)]);
  assert.equal(results[0].reason, 'only an evaluated offer can be prepared');
  assert.equal(results[1].reason, 'dossier already prepared');
  assert.equal(results[2].state, 'rejected');
  assert.equal(existsSync(prepFile()) ? readFileSync(prepFile(), 'utf8') : null, before);
});

test('preparer is rejected when a dossier is a_verifier, accepted over a dossier in another state', () => {
  evaluateRow4();
  const s = readStore();
  s.dossiers['4'] = { ...s.dossiers['6'] };
  writeFileSync(dossiersFile(), JSON.stringify(s));
  assert.equal(run([preparer('p1', 4)]).results[0].reason, 'dossier already prepared');
  s.dossiers['4'].state = 'a_refaire';
  writeFileSync(dossiersFile(), JSON.stringify(s));
  assert.equal(run([preparer('p2', 4)]).results[0].state, 'applied');
});

test('relance inserts a follow-up line after the last table row, before the next-pin lines', async () => {
  const { parseFollowups } = await import('../../../followup-cadence.mjs');
  writeFileSync(followupsFile(), '# Follow-ups\n\n| # | App# | Date | Company | Role | Channel | Contact | Notes |\n|---|------|------|---------|------|---------|---------|-------|\n| 1 | 5 | 2026-11-09 | Echo Systems | Staff Engineer | Email | recruiter@example.com | Fictional fixture |\n| 7 | 2 | 2026-11-10 | Borealis | Data Lead | Email |  | x |\n\n- next #2 2026-12-20\n');
  const { results } = run([relance('r1', 3, { created_at: '2026-11-27T23:30:00Z' })]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  const text = readFileSync(followupsFile(), 'utf8');
  const lines = text.split('\n');
  const i = lines.indexOf('| 8 | 3 | 2026-11-28 | Cobalt SAS | Engineering Manager | Other |  | Relance faite (Cap) |');
  assert.ok(i > 0, text);
  assert.ok(lines[i - 1].startsWith('| 7 |'));
  assert.equal(lines[i + 1], '');
  assert.equal(lines[i + 2], '- next #2 2026-12-20');
  const e = parseFollowups(text).find((x) => x.num === 8);
  assert.deepEqual([e.appNum, e.date, e.company, e.role, e.channel, e.notes], [3, '2026-11-28', 'Cobalt SAS', 'Engineering Manager', 'Other', 'Relance faite (Cap)']);
});

test('relance numbers from 1 and creates the header when follow-ups.md is missing', async () => {
  const { parseFollowups } = await import('../../../followup-cadence.mjs');
  rmSync(followupsFile());
  run([relance('r1', 2, { created_at: '2026-11-27T10:00:00Z' })]);
  const text = readFileSync(followupsFile(), 'utf8');
  assert.match(text, /^# Follow-ups\n\n\| # \| App# \| Date \| Company \| Role \| Channel \| Contact \| Notes \|\n\|---/);
  assert.deepEqual(parseFollowups(text).map((x) => [x.num, x.appNum]), [[1, 2]]);
});

test('relance: same ref and same Paris day twice writes one line, both applied; another day writes another', () => {
  const { results } = run([relance('r1', 3, { created_at: '2026-11-27T09:00:00Z' }), relance('r2', 3, { created_at: '2026-11-27T15:00:00Z' }), relance('r3', 3, { created_at: '2026-11-29T09:00:00Z' })]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'applied', 'applied']);
  const rows = readFileSync(followupsFile(), 'utf8').split('\n').filter((l) => l.includes('Relance faite (Cap)'));
  assert.deepEqual(rows.map((l) => l.split('|')[1].trim()), ['2', '3']);
});

test('relance is rejected on a row that was not sent or does not exist', () => {
  const before = readFileSync(followupsFile(), 'utf8');
  const { results } = run([relance('r1', 1), relance('r2', 7), relance('r3', 999)]);
  assert.equal(results[0].reason, 'not sent yet');
  assert.equal(results[1].reason, 'not sent yet');
  assert.equal(results[2].state, 'rejected');
  assert.equal(readFileSync(followupsFile(), 'utf8'), before);
});

test('relance accepts Applied, Responded, Assessment and Interview rows', () => {
  const { results } = run([relance('a', 2), relance('b', 5), relance('c', 6)]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'applied', 'applied']);
});

test('closed rows lose their contact on every pass, even without a request; the store is written only then', () => {
  setContact(6, CONTACT);
  const s = readStore();
  s.dossiers['7'] = { ...s.dossiers['6'], contact: { ...CONTACT } };
  s.dossiers['8'] = { ...s.dossiers['6'], contact: { ...CONTACT } };
  writeFileSync(dossiersFile(), JSON.stringify(s));
  const dry = run([], ['--dry-run']);
  assert.deepEqual(dry.results, []);
  assert.ok(readStore().dossiers['7'].contact);
  run([]);
  const after = readStore().dossiers;
  assert.equal(after['7'].contact, null);
  assert.equal(after['8'].contact, null);
  assert.ok(after['6'].contact, 'an open row keeps its contact');
  assert.ok(after['1'].contact);
  const text = readFileSync(dossiersFile(), 'utf8');
  const mtime = statSync(dossiersFile()).mtimeMs;
  run([]);
  assert.equal(readFileSync(dossiersFile(), 'utf8'), text);
  assert.equal(statSync(dossiersFile()).mtimeMs, mtime);
});

test('--dry-run writes none of dossiers.json, prep-requests.json and follow-ups.md', () => {
  evaluateRow4();
  const files = [dossiersFile(), prepFile(), followupsFile()];
  const before = files.map((f) => readFileSync(f, 'utf8'));
  const { results } = run([contacte('c', 1), preparer('p', 4), relance('r', 3)], ['--dry-run']);
  assert.deepEqual(results.map((r) => r.state), ['would_apply', 'would_apply', 'would_apply']);
  assert.deepEqual(files.map((f) => readFileSync(f, 'utf8')), before);
});

test('a throwing prep or follow-ups writer rejects only its own requests', async () => {
  const { applyRequests } = await import('../apply-requests.mjs');
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root();
  evaluateRow4();
  try {
    const out = await applyRequests([preparer('p', 4), relance('r', 3), contacte('c', 1)], {
      writePrep: () => { throw new Error('disk full'); }, writeFollowups: () => { throw new Error('read-only'); },
    });
    const by = Object.fromEntries(out.map((a) => [a.result.id, a.result]));
    assert.match(by.p.reason, /cannot write data\/prep-requests\.json: disk full/);
    assert.match(by.r.reason, /cannot write data\/follow-ups\.md: read-only/);
    assert.equal(by.c.state, 'applied');
  } finally { if (saved === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = saved; }
});

test('relance reads the status like stats does: a lowercase status cell counts as Applied', () => {
  writeFileSync(join(root(), 'data/applications.md'), readTracker().replace(/(\| 3 \|.*?\|)\s*Applied\s*\|/, '$1 applied |'));
  const { results } = run([relance('r1', 3)]);
  assert.equal(results[0].state, 'applied', results[0].reason);
});

test('preparer on a CRLF tracker with an Evaluated row is applied', () => {
  evaluateRow4();
  writeFileSync(join(root(), 'data/applications.md'), readTracker().replace(/\n/g, '\r\n'));
  const { results } = run([preparer('p1', 4)]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  assert.ok(readPrep().items['4']);
});

test('preparer is rejected when the routine would still leave the row out (Suspicious, no report); a low score alone is accepted', () => {
  evaluateRow4();
  assert.match(readTracker(), /\| 4 \|[^\n]*reports\/001-acme-pm\.md/);
  assert.equal(run([preparer('ok', 4)]).results[0].state, 'applied'); // 3.8/5: below the floor, still accepted
  rmSync(prepFile(), { force: true });
  const report = join(root(), 'reports/001-acme-pm.md');
  writeFileSync(report, readFileSync(report, 'utf8').replace('**Legitimacy:** High Confidence', '**Legitimacy:** Suspicious'));
  const sus = run([preparer('p1', 4)]).results[0];
  assert.equal(sus.state, 'rejected');
  assert.match(sus.reason, /suspecte/);
  assert.equal(existsSync(prepFile()), false);
  writeFileSync(join(root(), 'data/applications.md'), readTracker().replace(/(\| 4 \|[^\n]*?)\| \[1\]\(reports\/001-acme-pm\.md\) \|/, '$1| — |'));
  const none = run([preparer('p2', 4)]).results[0];
  assert.equal(none.state, 'rejected');
  assert.match(none.reason, /sans rapport/);
});

// ---- an aggregator listing (unconfirmed at the employer), prepared on the candidate's word (force_unconfirmed) ----
const AGG = 'https://fr.indeed.com/viewjob?jk=0123456789abcdef';
const AGG_KEY = 'indeed.com:0123456789abcdef'; // url-key.mjs postingKey(AGG)
const UNCONFIRMED = "annonce non confirmée chez l'employeur : recharge la page, puis réessaie";
// Row 4 evaluated, its report pointing at an aggregator listing.
const aggregatorRow4 = () => {
  evaluateRow4();
  const report = join(root(), 'reports/001-acme-pm.md');
  writeFileSync(report, readFileSync(report, 'utf8').replace('**URL:** https://jobs.acme.fr/offres/product-manager-42', `**URL:** ${AGG}`));
  assert.match(readFileSync(report, 'utf8'), /fr\.indeed\.com/);
};

test('preparer on an aggregator listing: refused without force_unconfirmed, with the new text; nothing written', () => {
  aggregatorRow4();
  const before = readFileSync(prepFile(), 'utf8');
  const r = run([preparer('p1', 4)]).results[0];
  assert.equal(r.state, 'rejected');
  assert.equal(r.reason, UNCONFIRMED);
  assert.equal(readFileSync(prepFile(), 'utf8'), before);
});

test('preparer with force_unconfirmed: true on an aggregator listing is applied and the flag is stored', () => {
  aggregatorRow4();
  const r = run([preparer('p1', 4, { created_at: '2026-11-27T09:00:00Z', force_unconfirmed: true })]).results[0];
  assert.equal(r.state, 'applied', r.reason);
  assert.deepEqual(readPrep().items['4'], { requested_at: '2026-11-27T09:00:00Z', force_unconfirmed: true, force_url_key: AGG_KEY });
  assert.deepEqual(readPrep().items['1'], { requested_at: '2026-11-26T08:15:00Z' }, 'other entries untouched');
  // a later forced request keeps the first date
  assert.equal(run([preparer('p2', 4, { created_at: '2026-11-28T09:00:00Z', force_unconfirmed: true })]).results[0].state, 'applied');
  assert.deepEqual(readPrep().items['4'], { requested_at: '2026-11-27T09:00:00Z', force_unconfirmed: true, force_url_key: AGG_KEY });
});

test('preparer with force_unconfirmed over an earlier plain entry adds the flag and keeps the date', () => {
  aggregatorRow4();
  writeFileSync(prepFile(), JSON.stringify({ schema: 1, items: { 4: { requested_at: '2026-11-20T09:00:00Z' } } }));
  assert.equal(run([preparer('p1', 4, { force_unconfirmed: true })]).results[0].state, 'applied');
  assert.deepEqual(readPrep().items['4'], { requested_at: '2026-11-20T09:00:00Z', force_unconfirmed: true, force_url_key: AGG_KEY });
});

test('preparer with force_unconfirmed over a forced entry of another posting re-ties the flag to the current URL', () => {
  aggregatorRow4();
  writeFileSync(prepFile(), JSON.stringify({ schema: 1, items: { 4: { requested_at: '2026-11-20T09:00:00Z', force_unconfirmed: true, force_url_key: 'indeed.com:fedcba9876543210' } } }));
  assert.equal(run([preparer('p1', 4, { force_unconfirmed: true })]).results[0].state, 'applied');
  assert.deepEqual(readPrep().items['4'], { requested_at: '2026-11-20T09:00:00Z', force_unconfirmed: true, force_url_key: AGG_KEY });
});

test('preparer with force_unconfirmed is still refused when another exclusion holds (Suspicious, tri ecarte, no report, dossier ready)', () => {
  aggregatorRow4();
  const report = join(root(), 'reports/001-acme-pm.md');
  const original = readFileSync(report, 'utf8');
  writeFileSync(report, original.replace('**Legitimacy:** High Confidence', '**Legitimacy:** Suspicious'));
  const sus = run([preparer('p1', 4, { force_unconfirmed: true })]).results[0];
  assert.equal(sus.state, 'rejected');
  assert.match(sus.reason, /suspecte/);
  writeFileSync(report, original);
  const capFile4 = join(root(), 'data/cap-offres.json');
  const capBefore = readFileSync(capFile4, 'utf8');
  const cap = JSON.parse(capBefore);
  cap.items['4'] = { ...cap.items['1'], tri: { ...cap.items['1'].tri, verdict: 'ecarte' } };
  writeFileSync(capFile4, JSON.stringify(cap));
  const tri = run([preparer('p2', 4, { force_unconfirmed: true })]).results[0];
  assert.equal(tri.state, 'rejected');
  assert.match(tri.reason, /écartée/);
  writeFileSync(capFile4, capBefore);
  const s = readStore();
  s.dossiers['4'] = { ...s.dossiers['1'] };
  writeFileSync(dossiersFile(), JSON.stringify(s));
  assert.equal(run([preparer('p3', 4, { force_unconfirmed: true })]).results[0].reason, 'dossier already prepared');
  delete s.dossiers['4'];
  writeFileSync(dossiersFile(), JSON.stringify(s));
  writeFileSync(join(root(), 'data/applications.md'), readTracker().replace(/(\| 4 \|[^\n]*?)\| \[1\]\(reports\/001-acme-pm\.md\) \|/, '$1| — |'));
  const none = run([preparer('p4', 4, { force_unconfirmed: true })]).results[0];
  assert.equal(none.state, 'rejected');
  assert.match(none.reason, /sans rapport/);
  assert.equal(readPrep().items['4'], undefined, 'no refused request is stored');
});

test('preparer: a force_unconfirmed that is not the boolean true is ignored (refused as unconfirmed, never stored)', () => {
  aggregatorRow4();
  for (const [i, v] of ['true', 1, 'yes', null, {}, [true], false].entries()) {
    const r = run([preparer(`p${i}`, 4, { force_unconfirmed: v })]).results[0];
    assert.equal(r.state, 'rejected', JSON.stringify(v));
    assert.equal(r.reason, UNCONFIRMED, JSON.stringify(v));
  }
  assert.equal(readPrep().items['4'], undefined);
});

test('contract: the body CapData.requestPrepare(num, { force: true }) writes is applied on an aggregator listing', async () => {
  aggregatorRow4();
  const written = await pageBodies(async (CapData) => { await CapData.requestPrepare(4, { force: true }); });
  assert.equal(written.length, 1);
  assert.equal(written[0].body.force_unconfirmed, true);
  const res = run(lines(written.map((w) => ({ id: w.id, data: w.body }))));
  assert.deepEqual(res.results.map((r) => r.state), ['applied'], JSON.stringify(res.results));
  assert.equal(readPrep().items['4'].force_unconfirmed, true);
  assert.equal(readPrep().items['4'].force_url_key, AGG_KEY);
});

test('an unreadable follow-ups.md rejects the relance with its reason; the status request and the write-back still happen', async () => {
  rmSync(followupsFile());
  mkdirSync(followupsFile()); // a directory: readFileSync throws EISDIR
  const out = run([st('s1', 3, 'Applied', 'Interview', { created_at: '2026-11-26T18:00:00Z' }), relance('r1', 5, { created_at: '2026-11-26T18:01:00Z' })]);
  const by = Object.fromEntries(out.results.map((r) => [r.id, r]));
  assert.equal(by.s1.state, 'applied', by.s1.reason);
  assert.equal(by.r1.state, 'rejected');
  assert.match(by.r1.reason, /cannot read data\/follow-ups\.md/);
  assert.equal(out.ops.length, 2);
  assert.match(row3(), /Interview/);
});

// ---- remettre / ecarter / remettre_url (Cap: the candidate overrides the morning sort) ----
const capFile = () => join(root(), 'data/cap-offres.json');
const readCap = () => JSON.parse(readFileSync(capFile(), 'utf8'));
const pipeFile = () => join(root(), 'data/pipeline.md');
const remettre = (id, ref, created_at) => req(id, { type: 'remettre', ref, created_at });
const ecarter = (id, ref, created_at) => req(id, { type: 'ecarter', ref, created_at });
const remettreUrl = (id, url, extra = {}) => req(id, { type: 'remettre_url', url, ...extra });
const KILO = 'https://jobs.kilo-exemple.test/offre/12';

test('remettre / ecarter on a row that is not Evaluated is refused, nothing is written', () => {
  const before = readFileSync(capFile(), 'utf8');
  const { results } = run([remettre('a', 3, '2026-11-27T10:00:00Z'), ecarter('b', 3, '2026-11-27T10:01:00Z'), remettre('c', 999, '2026-11-27T10:02:00Z')]);
  assert.equal(results[0].state, 'rejected');
  assert.equal(results[0].reason, 'only an evaluated offer can be sorted');
  assert.equal(results[1].reason, 'only an evaluated offer can be sorted');
  assert.equal(results[2].reason, 'row not found');
  assert.equal(readFileSync(capFile(), 'utf8'), before);
});

test('remettre / ecarter write par_candidat; the most recent created_at wins in one pass, whatever the input order', () => {
  evaluateRow4();
  const first = run([ecarter('e', 4, '2026-11-27T10:00:00Z'), remettre('r', 4, '2026-11-27T11:00:00Z')]);
  assert.deepEqual(first.results.map((r) => r.state), ['applied', 'applied']);
  assert.deepEqual(readCap().items['4'].tri.par_candidat, { verdict: 'garde', at: '2026-11-27T11:00:00Z' });
  const second = run([remettre('r2', 4, '2026-11-28T10:00:00Z'), ecarter('e2', 4, '2026-11-28T11:00:00Z')]);
  assert.deepEqual(second.results.map((r) => r.state), ['applied', 'applied']);
  assert.deepEqual(readCap().items['4'].tri.par_candidat, { verdict: 'ecarte', at: '2026-11-28T11:00:00Z' });
  assert.equal(readCap().items['1'].tri.verdict, 'garde'); // the other items are kept
});

test('an older request does not override a newer choice already in the registry', () => {
  evaluateRow4();
  run([ecarter('new', 4, '2026-11-28T11:00:00Z')]);
  const { results } = run([remettre('old', 4, '2026-11-27T10:00:00Z')]);
  assert.equal(results[0].state, 'applied');
  assert.deepEqual(readCap().items['4'].tri.par_candidat, { verdict: 'ecarte', at: '2026-11-28T11:00:00Z' });
});

test('remettre / ecarter on a damaged registry are refused and the file is left as it is', () => {
  evaluateRow4();
  writeFileSync(capFile(), '{"schema": 1, "items": {"4": ');
  const { results } = run([remettre('r', 4, '2026-11-27T10:00:00Z'), ecarter('e', 4, '2026-11-27T10:01:00Z')]);
  assert.deepEqual(results.map((r) => r.state), ['rejected', 'rejected']);
  assert.match(results[0].reason, /cannot read data\/cap-offres\.json/);
  assert.equal(readFileSync(capFile(), 'utf8'), '{"schema": 1, "items": {"4": ');
});

test('remettre / ecarter never touch the tracker', () => {
  evaluateRow4();
  const before = readTracker();
  run([ecarter('e', 4, '2026-11-27T10:00:00Z')]);
  assert.equal(readTracker(), before);
});

test('remettre_url: a URL absent from the discard log is refused; a damaged request is refused by validation', () => {
  const before = readFileSync(pipeFile(), 'utf8');
  const { results } = run([
    remettreUrl('a', 'https://jobs.inconnu.test/offre/1'),
    remettreUrl('b', 'javascript:alert(1)'),
    remettreUrl('c', 'http://jobs.kilo-exemple.test/offre/12'),
    remettreUrl('d', `https://jobs.kilo-exemple.test/${'x'.repeat(500)}`),
    remettreUrl('e', 'https://jobs.kilo-exemple.test/offre/12\nx'),
    remettreUrl('f', 42),
    remettreUrl('g', 'https://jobs.kilo-exemple.test/offre/12 | autre'),
  ]);
  assert.equal(results[0].reason, 'not in discard log');
  assert.ok(results.slice(1).every((r) => r.state === 'rejected' && r.reason && r.reason !== 'not in discard log' && r.reason !== 'ref must be a positive integer'), JSON.stringify(results));
  assert.equal(readFileSync(pipeFile(), 'utf8'), before);
});

test('remettre_url adds the line once, with company and role from scan-history; a second identical request is refused', () => {
  const { results } = run([remettreUrl('a', KILO, { created_at: '2026-11-27T10:00:00Z' }), remettreUrl('b', KILO, { created_at: '2026-11-27T10:01:00Z' })]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  assert.equal(results[1].state, 'rejected');
  assert.equal(results[1].reason, 'already in pipeline');
  const lines = readFileSync(pipeFile(), 'utf8').split('\n').filter((l) => l.includes('kilo-exemple'));
  assert.deepEqual(lines, [`- [ ] ${KILO} | Kilo Exemple | Comptable`]);
  assert.equal(run([remettreUrl('c', KILO)]).results[0].reason, 'already in pipeline'); // across passes too
});

test('remettre_url without a scan-history row gives a bare line, placed after the last Pending line', () => {
  const url = 'https://careers.hotel-exemple.test/offres/77';
  writeFileSync(pipeFile(), '# Pipeline\n\n## Pending\n\n- [ ] https://a.exemple.test/1\n- [!] https://b.exemple.test/2 — JD unavailable\n- [ ] https://c.exemple.test/3 | C | Role\n\n## Processed\n\n- [x] https://d.exemple.test/4 | D | Done\n');
  const { results } = run([remettreUrl('a', url)]);
  assert.equal(results[0].state, 'applied', results[0].reason);
  assert.equal(readFileSync(pipeFile(), 'utf8'),
    `# Pipeline\n\n## Pending\n\n- [ ] https://a.exemple.test/1\n- [!] https://b.exemple.test/2 — JD unavailable\n- [ ] https://c.exemple.test/3 | C | Role\n- [ ] ${url}\n\n## Processed\n\n- [x] https://d.exemple.test/4 | D | Done\n`);
});

test('remettre_url is refused for a URL that is Pending (- [ ] or - [!]) or already in the tracker', () => {
  writeFileSync(pipeFile(), `# Pipeline\n\n## Pending\n\n- [!] ${KILO} — JD unavailable; paste text\n`);
  assert.equal(run([remettreUrl('a', KILO)]).results[0].reason, 'already in pipeline');
  writeFileSync(pipeFile(), '# Pipeline\n\n## Pending\n');
  // row 4 links a report whose URL is the posting (with tracking parameters)
  writeFileSync(join(root(), 'reports/090-kilo.md'), `# Evaluation: Kilo Exemple\n\n**Date:** 2026-11-25\n**URL:** ${KILO}?utm_source=x\n**Score:** 3.8/5\n`);
  writeFileSync(join(root(), 'data/applications.md'), readTracker().replace(/(\| 4 \|[^\n]*?)\| ❌ \| — \|/, '$1| ❌ | [90](reports/090-kilo.md) |'));
  assert.equal(run([remettreUrl('b', KILO)]).results[0].reason, 'already in pipeline');
  assert.doesNotMatch(readFileSync(pipeFile(), 'utf8'), /kilo/);
});

test('remettre_url cleans company and role scraped from scan-history: one line, no pipe, no control character', () => {
  const sh = join(root(), 'data/scan-history.tsv');
  writeFileSync(sh, `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${KILO}\t2026-11-25\tkilo\tCompta | Paie\u0007\tKilo | Exemple\tskipped\n`);
  run([remettreUrl('a', KILO)]);
  assert.ok(readFileSync(pipeFile(), 'utf8').split('\n').includes(`- [ ] ${KILO} | Kilo Exemple | Compta Paie`));
});

test('--dry-run: remettre, ecarter and remettre_url give would_apply and write nothing', () => {
  evaluateRow4();
  const before = [capFile(), pipeFile()].map((f) => readFileSync(f, 'utf8'));
  const { results } = run([remettre('r', 4, '2026-11-27T10:00:00Z'), remettreUrl('u', KILO)], ['--dry-run']);
  assert.deepEqual(results.map((r) => r.state), ['would_apply', 'would_apply']);
  assert.deepEqual([capFile(), pipeFile()].map((f) => readFileSync(f, 'utf8')), before);
});

test('a throwing cap or pipeline writer rejects only its own requests', async () => {
  const { applyRequests } = await import('../apply-requests.mjs');
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root();
  evaluateRow4();
  try {
    const out = await applyRequests([remettre('r', 4, '2026-11-27T10:00:00Z'), remettreUrl('u', KILO), contacte('c', 1)], {
      writeCapOffres: () => { throw new Error('disk full'); }, writePipeline: () => { throw new Error('read-only'); },
    });
    const by = Object.fromEntries(out.map((a) => [a.result.id, a.result]));
    assert.match(by.r.reason, /cannot write data\/cap-offres\.json: disk full/);
    assert.match(by.u.reason, /cannot write data\/pipeline\.md: read-only/);
    assert.equal(by.c.state, 'applied');
  } finally { if (saved === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = saved; }
});

test('remettre_url finds a localized Pending section (En attente / Traitees)', () => {
  const url = 'https://careers.hotel-exemple.test/offres/77';
  writeFileSync(pipeFile(), '# Pipeline\n\n## En attente\n\n- [ ] https://a.exemple.test/1\n\n## Traitées\n\n- [x] https://d.exemple.test/4\n');
  assert.equal(run([remettreUrl('a', url)]).results[0].state, 'applied');
  assert.equal(readFileSync(pipeFile(), 'utf8'),
    `# Pipeline\n\n## En attente\n\n- [ ] https://a.exemple.test/1\n- [ ] ${url}\n\n## Traitées\n\n- [x] https://d.exemple.test/4\n`);
});

test('remettre_url with no pending section lands just before the processed one', () => {
  const url = 'https://careers.hotel-exemple.test/offres/77';
  writeFileSync(pipeFile(), '# Pipeline\n\n## Processed\n\n- [x] https://d.exemple.test/4\n');
  assert.equal(run([remettreUrl('a', url)]).results[0].state, 'applied');
  assert.equal(readFileSync(pipeFile(), 'utf8'), `# Pipeline\n\n- [ ] ${url}\n\n## Processed\n\n- [x] https://d.exemple.test/4\n`);
});

test('remettre_url keeps CRLF and places the line in the Pending section', () => {
  const url = 'https://careers.hotel-exemple.test/offres/77';
  writeFileSync(pipeFile(), '# Pipeline\r\n\r\n## Pending\r\n\r\n- [ ] https://a.exemple.test/1\r\n\r\n## Processed\r\n\r\n- [x] https://d.exemple.test/4\r\n');
  assert.equal(run([remettreUrl('a', url)]).results[0].state, 'applied');
  assert.equal(readFileSync(pipeFile(), 'utf8'),
    `# Pipeline\r\n\r\n## Pending\r\n\r\n- [ ] https://a.exemple.test/1\r\n- [ ] ${url}\r\n\r\n## Processed\r\n\r\n- [x] https://d.exemple.test/4\r\n`);
});

test('preparer is rejected for a row the morning sort set aside or left to check, accepted again once the candidate keeps it', () => {
  evaluateRow4();
  const setTri = (verdict, par = null) => writeFileSync(join(root(), 'data/cap-offres.json'), JSON.stringify({ schema: 1, items: {
    4: { tri: { verdict, par_candidat: par ? { verdict: par, at: '2026-12-02T08:00:00Z' } : null } },
  } }));
  setTri('a_verifier');
  const a = run([preparer('p1', 4)]).results[0];
  assert.equal(a.state, 'rejected');
  assert.equal(a.reason, "offre à vérifier : garde-la d'abord");
  setTri('ecarte');
  assert.equal(run([preparer('p2', 4)]).results[0].reason, "offre écartée : remets-la d'abord");
  assert.equal(existsSync(prepFile()) && readPrep().items['4'] !== undefined, false);
  setTri('ecarte', 'garde');
  assert.equal(run([preparer('p3', 4)]).results[0].state, 'applied');
});

// ---- analyser / kit (Cap: « Analyser cette offre » and the form-kit answers) ----
const anaFile = () => join(root(), 'data/cap-analyses.json');
const readAna = () => JSON.parse(readFileSync(anaFile(), 'utf8'));
const kitFile = () => join(root(), 'data/form-kit.json');
const readKit = () => JSON.parse(readFileSync(kitFile(), 'utf8'));
const analyser = (id, url, extra = {}) => req(id, { type: 'analyser', url, ...extra });
const kit = (id, key, value, extra = {}) => req(id, { type: 'kit', key, value, ...extra });
const NEW_URL = 'https://jobs.lima-exemple.test/offre/77';

test('analyser writes cap-analyses en_attente, keyed by the request id', () => {
  const { results } = run([analyser('an1', NEW_URL, { created_at: '2026-12-02T09:00:00Z' })]);
  assert.deepEqual([results[0].state, results[0].reason], ['applied', null]);
  assert.deepEqual(readAna(), { schema: 1, items: { an1: { url: NEW_URL, text: null, requested_at: '2026-12-02T09:00:00Z', state: 'en_attente', num: null, raison: null } } });
});

test('analyser keeps the pasted text; text over 20000 characters or with a control character is refused', () => {
  const { results } = run([
    analyser('t1', NEW_URL, { text: 'Poste\nde chef de projet\tà Lima' }),
    analyser('t2', `${NEW_URL}2`, { text: 'x'.repeat(20001) }),
    analyser('t3', `${NEW_URL}3`, { text: 'bad\u0007' }),
    analyser('t4', `${NEW_URL}4`, { text: '' }),
  ]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'rejected', 'rejected', 'rejected']);
  assert.equal(readAna().items.t1.text, 'Poste\nde chef de projet\tà Lima');
  assert.deepEqual(Object.keys(readAna().items), ['t1']);
});

test('analyser refuses non-https and known urls', () => {
  const { results } = run([
    analyser('a', 'http://jobs.lima-exemple.test/offre/1'),
    analyser('b', 'https://jobs.lima-exemple.test/offre 1'),
    analyser('c', 'https://jobs.acme.fr/offres/product-manager-42?utm_source=x'), // report URL of row 1
    analyser('d', `https://x.test/${'a'.repeat(500)}`),
  ]);
  assert.deepEqual(results.map((r) => r.reason), ['invalid url', 'invalid url', 'already in tracker', 'invalid url']);
  assert.ok(results.every((r) => r.state === 'rejected'));
  assert.equal(existsSync(anaFile()), false);
});

test('analyser refuses a URL already in the tracker rows (URL column)', () => {
  writeFileSync(join(root(), 'data/applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n'
    + `| 9 | 2026-11-20 | Lima | Chef de projet | 4.0/5 | Applied | ❌ | — | Fictional fixture | ${NEW_URL} |\n`);
  assert.equal(run([analyser('a', NEW_URL)]).results[0].reason, 'already in tracker');
});

test('analyser refuses a URL already en_attente or en_cours, also twice in one run', () => {
  const first = run([analyser('a', NEW_URL, { created_at: '2026-12-02T09:00:00Z' }), analyser('b', `${NEW_URL}?utm_source=x`, { created_at: '2026-12-02T09:01:00Z' })]);
  assert.deepEqual(first.results.map((r) => [r.state, r.reason]), [['applied', null], ['rejected', 'already requested']]);
  const doc = readAna(); doc.items.a.state = 'en_cours'; writeFileSync(anaFile(), JSON.stringify(doc));
  assert.equal(run([analyser('c', NEW_URL)]).results[0].reason, 'already requested');
  assert.deepEqual(Object.keys(readAna().items), ['a']);
});

test('analyser: a faite or refusee item does not block a new request', () => {
  writeFileSync(anaFile(), JSON.stringify({ schema: 1, items: { old: { url: NEW_URL, text: null, requested_at: '2026-11-01T09:00:00Z', state: 'refusee', num: null, raison: 'fermée' } } }));
  assert.equal(run([analyser('n', NEW_URL)]).results[0].state, 'applied');
  assert.deepEqual(Object.keys(readAna().items).sort(), ['n', 'old']);
});

test('analyser with text revives texte_requis', () => {
  writeFileSync(anaFile(), JSON.stringify({ schema: 1, items: { old: { url: NEW_URL, text: null, requested_at: '2026-12-01T09:00:00Z', state: 'texte_requis', num: null, raison: 'page illisible' } } }));
  const { results } = run([analyser('n', NEW_URL, { text: 'Le texte collé', created_at: '2026-12-02T09:00:00Z' })]);
  assert.deepEqual([results[0].state, results[0].reason], ['applied', null]);
  const doc = readAna();
  assert.deepEqual(Object.keys(doc.items), ['old']);
  assert.equal(doc.items.old.state, 'en_attente');
  assert.equal(doc.items.old.text, 'Le texte collé');
  assert.equal(doc.items.old.raison, null);
  // a repeat is now « already requested »
  assert.equal(run([analyser('m', NEW_URL, { text: 'encore' })]).results[0].reason, 'already requested');
});

test('analyser on an unreadable cap-analyses.json is refused and the file is left as it is', () => {
  writeFileSync(anaFile(), '{nope');
  const { results } = run([analyser('a', NEW_URL), kit('k', 'notice', '1 mois')]);
  assert.equal(results[0].state, 'rejected');
  assert.match(results[0].reason, /cap-analyses\.json/);
  assert.equal(results[1].state, 'applied');
  assert.equal(readFileSync(anaFile(), 'utf8'), '{nope');
});

test('kit writes form-kit.json newest wins', () => {
  const { results } = run([
    kit('k2', 'notice', 'deux mois', { created_at: '2026-12-02T10:00:00Z' }),
    kit('k1', 'notice', 'un mois', { created_at: '2026-12-02T09:00:00Z' }),
    kit('k3', 'mobility', 'Île-de-France', { created_at: '2026-12-02T09:30:00Z' }),
  ]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'applied', 'applied']);
  assert.deepEqual(readKit(), { schema: 1, values: { notice: 'deux mois', mobility: 'Île-de-France' } });
  // a later run keeps the other keys
  run([kit('k4', 'salary_sentence', 'Selon le poste', { created_at: '2026-12-03T09:00:00Z' })]);
  assert.deepEqual(readKit(), { schema: 1, values: { notice: 'deux mois', mobility: 'Île-de-France', salary_sentence: 'Selon le poste' } });
});

test('kit request accepts agent_public', () => {
  const { results } = run([kit('ap', 'agent_public', 'Non')]);
  assert.equal(results[0].state, 'applied');
  assert.deepEqual(readKit(), { schema: 1, values: { agent_public: 'Non' } });
  assert.equal(run([kit('civ', 'civilite', 'Madame')]).results[0].state, 'rejected');
});

test('kit refuses unknown key, empty, multi-line and over-long values', () => {
  const { results } = run([
    kit('a', 'email', 'x@y.test'), kit('b', 'notice', ''), kit('c', 'notice', 'a\nb'),
    kit('d', 'notice', 'x'.repeat(301)), kit('e', 'notice', 42),
  ]);
  assert.ok(results.every((r) => r.state === 'rejected' && r.reason && r.applied_at === null));
  assert.equal(existsSync(kitFile()), false);
  assert.equal(run([kit('ok', 'notice', 'x'.repeat(300))]).results[0].state, 'applied');
});

test('kit on an unreadable form-kit.json is refused and the file is left as it is', () => {
  writeFileSync(kitFile(), '[]');
  assert.equal(run([kit('a', 'notice', '1 mois')]).results[0].state, 'rejected');
  assert.equal(readFileSync(kitFile(), 'utf8'), '[]');
});

test('--dry-run: analyser and kit give would_apply and write nothing', () => {
  const { results } = run([analyser('a', NEW_URL), kit('k', 'notice', '1 mois')], ['--dry-run']);
  assert.deepEqual(results.map((r) => r.state), ['would_apply', 'would_apply']);
  assert.equal(existsSync(anaFile()), false);
  assert.equal(existsSync(kitFile()), false);
});

test('a throwing analyses or kit writer rejects only its own requests', async () => {
  const { applyRequests } = await import('../apply-requests.mjs');
  const prev = process.env.CAREER_OPS_ROOT; process.env.CAREER_OPS_ROOT = root();
  try {
    const out = await applyRequests([analyser('a', NEW_URL), kit('k', 'notice', '1 mois'), contacte('c', 1)], {
      writeCapAnalyses: () => { throw new Error('disk full'); }, writeFormKit: () => { throw new Error('read-only'); },
    });
    const by = Object.fromEntries(out.map((o) => [o.result.id, o.result]));
    assert.equal(by.a.state, 'rejected'); assert.match(by.a.reason, /disk full/);
    assert.equal(by.k.state, 'rejected'); assert.match(by.k.reason, /read-only/);
  } finally { if (prev === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = prev; }
});

// ---- depanner / annuler_correction (Cap: ask for a repair, undo a code repair; both only noted, the session acts on waking) ----
const corrFile = () => join(root(), 'data/corrections.json');
const corr = (id, extra = {}) => ({ id, at: '2026-12-09T08:00:00Z', souci: 'routine_echec', cause: 'Cause fictive', type: 'code', etat: 'en_service', pr: 41, sha: 'abc1234', resume: 'Résumé fictif', rechute: false, ...extra });
const depanner = (id, souci, extra = {}) => req(id, { type: 'depanner', souci, ...extra });
const annuler = (id, cid, extra = {}) => req(id, { type: 'annuler_correction', id: cid, ...extra });
const treeFiles = () => readdirSync(join(root(), 'data')).sort().join(',');
const queueFile = () => join(root(), 'data/depannage-a-faire.json');
const readQueue = () => JSON.parse(readFileSync(queueFile(), 'utf8'));

test('apply-requests depanner validates souci', () => {
  const before = treeFiles();
  const { results } = run([
    depanner('d1', 'routine_echec'),
    depanner('d2', 'routine_absente'),
    depanner('d3', 'donnees_anciennes'),
    depanner('d4', 'outlook'),
    depanner('d5', undefined),
    depanner('d6', 'routine_echec; rm -rf'),
    req('d7', { type: 'depanner', souci: ['routine_echec'] }),
  ]);
  assert.deepEqual(results.map((r) => r.state), ['applied', 'applied', 'applied', 'rejected', 'rejected', 'rejected', 'rejected']);
  assert.ok(results.slice(0, 3).every((r) => r.reason === null && r.applied_at));
  // only the dépannage queue is written (F1): the tracker and the other stores are not touched
  assert.equal(treeFiles(), [...before.split(','), 'depannage-a-faire.json'].sort().join(','));
  assert.deepEqual(readQueue().items.map((x) => [x.request_id, x.souci]), [['d1', 'routine_echec'], ['d2', 'routine_absente'], ['d3', 'donnees_anciennes']]);
  rmSync(queueFile());
  assert.deepEqual(run([depanner('x', 'routine_echec')], ['--dry-run']).results.map((r) => r.state), ['would_apply']);
  assert.equal(existsSync(queueFile()), false, 'a dry run writes no queue');
});

test('annuler_correction only for code en_service', () => {
  writeFileSync(corrFile(), JSON.stringify({ schema: 1, items: [
    corr('c-code-00000001'),
    corr('c-code-00000002', { etat: 'annulee' }),
    corr('c-code-00000003', { etat: 'a_valider' }),
    corr('c-data-00000001', { type: 'donnees' }),
    corr('c-ext-000000001', { type: 'exterieur' }),
    corr('c-code-00000004', { sha: null }),
  ] }));
  const before = readFileSync(corrFile(), 'utf8');
  const { results } = run([
    annuler('n1', 'c-code-00000001'),
    annuler('n2', 'c-code-00000002'),
    annuler('n3', 'c-code-00000003'),
    annuler('n4', 'c-data-00000001'),
    annuler('n5', 'c-ext-000000001'),
    annuler('n9', 'c-code-00000004'),
    annuler('n6', 'c-nulle-0000001'),
    annuler('n7', 'pas un id'),
    req('n8', { type: 'annuler_correction' }),
  ]);
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.deepEqual(results.map((r) => r.state), ['applied', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
  for (const id of ['n2', 'n3', 'n4', 'n5']) assert.equal(by[id].reason, 'correction non annulable', id);
  assert.equal(by.n9.reason, 'correction non annulable', 'no sha: nothing to revert (M2)');
  assert.equal(by.n6.reason, 'correction introuvable');
  assert.equal(readFileSync(corrFile(), 'utf8'), before); // read-only
  assert.deepEqual(readQueue().items.map((x) => [x.request_id, x.type, x.id]), [['n1', 'annuler_correction', 'c-code-00000001']], 'only the applied one is queued');
});

test('dépannage queue (F1): an annuler_correction applied with no session wake waits in data/depannage-a-faire.json, once', () => {
  writeFileSync(corrFile(), JSON.stringify({ schema: 1, items: [corr('c-code-00000001')] }));
  // the routine applies the page's requests (step 2): nobody acts on them then, so they are queued for the Cap session
  const first = run([annuler('a1', 'c-code-00000001', { created_at: '2026-12-10T07:10:00Z' })]);
  assert.equal(first.results[0].state, 'applied');
  assert.deepEqual(readQueue(), { schema: 1, items: [{ request_id: 'a1', type: 'annuler_correction', id: 'c-code-00000001', at: '2026-12-10T07:10:00.000Z' }] });
  // the same request seen again (its write-back failed, so it is still pending): applied, not queued twice
  const again = run([annuler('a1', 'c-code-00000001', { created_at: '2026-12-10T07:10:00Z' }), depanner('requests/d1', 'routine_echec')]);
  assert.deepEqual(again.results.map((r) => r.state), ['applied', 'applied']);
  assert.deepEqual(readQueue().items.map((x) => x.request_id), ['a1', 'd1']);
});

test('dépannage queue (F1): capped at 20, a request id that is not a plain name is refused, a damaged queue is refused and left as it is', () => {
  const many = Array.from({ length: 21 }, (_, i) => depanner(`q${String(i).padStart(2, '0')}`, 'routine_echec'));
  const { results } = run(many);
  assert.deepEqual(results.slice(0, 20).map((r) => r.state), Array(20).fill('applied'));
  assert.equal(results[20].state, 'rejected');
  assert.equal(results[20].reason, 'file de dépannage pleine');
  assert.equal(readQueue().items.length, 20);
  rmSync(queueFile());
  const odd = run([depanner('x y', 'routine_echec')]);
  assert.equal(odd.results[0].state, 'rejected');
  assert.equal(existsSync(queueFile()), false);
  writeFileSync(queueFile(), '{nope');
  const bad = run([depanner('d1', 'routine_echec'), req('k1', { type: 'kit', key: 'notice', value: 'Un mois' })]);
  const by = Object.fromEntries(bad.results.map((r) => [r.id, r]));
  assert.equal(by.d1.state, 'rejected');
  assert.match(by.d1.reason, /depannage-a-faire\.json/);
  assert.equal(by.k1.state, 'applied', 'the other requests are not held up');
  assert.equal(readFileSync(queueFile(), 'utf8'), '{nope');
});

test('annuler_correction with no registry is not found; with an unreadable one it is refused and the file is left as it is', () => {
  assert.equal(run([annuler('n1', 'c-code-00000001')]).results[0].reason, 'correction introuvable');
  assert.equal(existsSync(corrFile()), false);
  writeFileSync(corrFile(), '{nope');
  const { results } = run([annuler('n2', 'c-code-00000001'), depanner('d1', 'routine_echec')]);
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  assert.equal(by.n2.state, 'rejected');
  assert.match(by.n2.reason, /corrections\.json/);
  assert.equal(by.d1.state, 'applied');
  assert.equal(readFileSync(corrFile(), 'utf8'), '{nope');
});
