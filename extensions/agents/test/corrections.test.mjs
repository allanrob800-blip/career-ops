import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readCorrections, writeCorrections, addCorrection, setCorrection } from '../lib/corrections.mjs';

const item = (extra = {}) => ({ id: 'c-20261209-aaaa', at: '2026-12-09T08:00:00Z', souci: 'routine_echec', cause: 'Fichier de suivi trop long', type: 'code', etat: 'a_valider', pr: null, sha: null, resume: 'Le suivi est coupé avant la limite', rechute: false, ...extra });
function withRoot(content, fn) {
  const root = mkdtempSync(join(tmpdir(), 'corr-'));
  try {
    mkdirSync(join(root, 'data'));
    if (content !== null) writeFileSync(join(root, 'data', 'corrections.json'), content);
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'corrections.mjs');
function cli(root, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

test('readCorrections: absent file gives an empty registry; an unreadable one throws', () => {
  withRoot(null, (r) => assert.deepEqual(readCorrections(r), { schema: 1, items: [] }));
  for (const c of ['{nope', '[]', '{"schema":2,"items":[]}', '{"schema":1,"items":{}}', 'null']) withRoot(c, (r) => assert.throws(() => readCorrections(r), undefined, c));
});

test('corrections add and set round-trip', () => withRoot(null, (r) => {
  const doc = readCorrections(r);
  addCorrection(doc, item());
  writeCorrections(r, doc);
  assert.deepEqual(readdirSync(join(r, 'data')), ['corrections.json']);
  assert.deepEqual(readCorrections(r), { schema: 1, items: [item()] });
  const again = readCorrections(r);
  setCorrection(again, 'c-20261209-aaaa', { etat: 'en_service', sha: 'abc1234', pr: 41 });
  writeCorrections(r, again);
  assert.deepEqual(readCorrections(r).items[0], item({ etat: 'en_service', sha: 'abc1234', pr: 41 }));
  assert.throws(() => setCorrection(again, 'c-inconnu-0000', { etat: 'annulee' }));
  assert.throws(() => setCorrection(again, 'c-20261209-aaaa', { etat: 'nope' }));
}));

test('invalid corrections are refused and dropped on read', () => {
  const doc = { schema: 1, items: [] };
  for (const bad of [item({ id: 'x-20261209-aaaa' }), item({ id: 'c-short' }), item({ cause: 'x'.repeat(201) }), item({ resume: 'a\nb' }), item({ type: 'autre' }), item({ pr: 0 }), item({ rechute: 'non' }), item({ at: 'hier' })]) {
    assert.throws(() => addCorrection(doc, bad));
  }
  withRoot(JSON.stringify({ schema: 1, items: [item(), item({ id: 'c-bad', etat: 'x' }), 'x'] }), (r) => assert.equal(readCorrections(r).items.length, 1));
});

test('duplicate id refused', () => {
  const doc = { schema: 1, items: [] };
  addCorrection(doc, item());
  assert.throws(() => addCorrection(doc, item({ resume: 'autre' })), /already exists/);
  assert.equal(doc.items.length, 1);
});

test('CLI add reads a file, set changes etat; a damaged registry is refused and left untouched', () => withRoot(null, (r) => {
  const f = join(r, 'entry.json');
  writeFileSync(f, JSON.stringify(item()));
  assert.deepEqual(cli(r, ['add', '--file', f]), { code: 0, out: { ok: true, id: 'c-20261209-aaaa' } });
  assert.equal(cli(r, ['add', '--file', f]).code, 1);
  const s = cli(r, ['set', '--id', 'c-20261209-aaaa', '--etat', 'en_service', '--sha', 'abc1234', '--pr', '7']);
  assert.equal(s.code, 0);
  assert.deepEqual([s.out.item.etat, s.out.item.sha, s.out.item.pr], ['en_service', 'abc1234', 7]);
  for (const args of [['set', '--id', 'c-20261209-aaaa'], ['set', '--id', '../x', '--etat', 'annulee'], ['set', '--id', 'c-20261209-aaaa', '--etat', 'annulee', '--pr', '0'], ['set', '--id', 'c-20261209-aaaa', '--etat', 'annulee', '--bogus', '1'], ['nope']]) {
    assert.equal(cli(r, args).code, 1, args.join(' '));
  }
  writeFileSync(join(r, 'data', 'corrections.json'), '{nope');
  const bad = cli(r, ['set', '--id', 'c-20261209-aaaa', '--etat', 'annulee']);
  assert.equal(bad.code, 1);
  assert.match(bad.out.error, /corrections\.json/);
  assert.equal(readFileSync(join(r, 'data', 'corrections.json'), 'utf8'), '{nope');
}));

test('set and add refuse a registry with an invalid item, byte-identical; extra fields on valid items are kept', () => withRoot(null, (r) => {
  const file = join(r, 'data', 'corrections.json');
  const f = join(r, 'entry.json');
  writeFileSync(f, JSON.stringify(item({ id: 'c-20261209-bbbb' })));
  const mixed = `${JSON.stringify({ schema: 1, items: [item(), item({ id: 'c-20261209-cccc', cause: 'x'.repeat(201) })] }, null, 2)}\n`;
  writeFileSync(file, mixed);
  for (const args of [['set', '--id', 'c-20261209-aaaa', '--etat', 'annulee'], ['add', '--file', f]]) {
    const res = cli(r, args);
    assert.equal(res.code, 1);
    assert.match(res.out.error, /#1 \(c-20261209-cccc\)/);
    assert.equal(readFileSync(file, 'utf8'), mixed);
  }
  writeFileSync(file, JSON.stringify({ schema: 1, items: [{ ...item(), futur: { a: 1 } }] }));
  assert.equal(cli(r, ['set', '--id', 'c-20261209-aaaa', '--etat', 'en_service']).code, 0);
  const kept = JSON.parse(readFileSync(file, 'utf8')).items[0];
  assert.deepEqual([kept.etat, kept.futur], ['en_service', { a: 1 }]);
}));

test('at must carry Z or an offset', () => {
  const doc = { schema: 1, items: [] };
  for (const at of ['2026-12-09T08:00:00', '2026-12-09', '2026-12-09T08:00']) assert.throws(() => addCorrection(doc, item({ at })), undefined, at);
  addCorrection(doc, item({ at: '2026-12-09T08:00:00+01:00' }));
  assert.equal(doc.items.length, 1);
});

// ---- the dépannage queue (data/depannage-a-faire.json), read and emptied by the Cap session (F1) ----
const qItem = (request_id, extra = {}) => ({ request_id, type: 'depanner', souci: 'routine_echec', at: '2026-12-10T07:10:00.000Z', ...extra });
test('CLI queue lists the dépannage queue, queue-done removes one request; a bad id or a damaged queue is refused', () => withRoot(null, (r) => {
  const file = join(r, 'data', 'depannage-a-faire.json');
  assert.deepEqual(cli(r, ['queue']), { code: 0, out: { ok: true, items: [] } });
  writeFileSync(file, JSON.stringify({ schema: 1, items: [qItem('0b4e1c2a-1111-4a4a-8888-aaaaaaaaaaaa'), qItem('d2', { type: 'annuler_correction', souci: undefined, id: 'c-20261209-aaaa' })] }));
  assert.deepEqual(cli(r, ['queue']).out.items.map((x) => x.request_id), ['0b4e1c2a-1111-4a4a-8888-aaaaaaaaaaaa', 'd2']);
  assert.deepEqual(cli(r, ['queue-done', '--request', '0b4e1c2a-1111-4a4a-8888-aaaaaaaaaaaa']), { code: 0, out: { ok: true, removed: true, left: 1 } });
  assert.deepEqual(cli(r, ['queue-done', '--request', '0b4e1c2a-1111-4a4a-8888-aaaaaaaaaaaa']), { code: 0, out: { ok: true, removed: false, left: 1 } });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).items.map((x) => x.request_id), ['d2']);
  for (const args of [['queue-done'], ['queue-done', '--request', 'x y'], ['queue-done', '--request', '../d2'], ['queue', '--request', 'd2']]) {
    assert.equal(cli(r, args).code, 1, args.join(' '));
  }
  writeFileSync(file, '{nope');
  for (const args of [['queue'], ['queue-done', '--request', 'd2']]) {
    const bad = cli(r, args);
    assert.equal(bad.code, 1);
    assert.match(bad.out.error, /depannage-a-faire\.json/);
  }
  assert.equal(readFileSync(file, 'utf8'), '{nope');
  writeFileSync(file, JSON.stringify({ schema: 1, items: [qItem('d1', { souci: 'outlook' })] }));
  assert.equal(cli(r, ['queue']).code, 1, 'an invalid item is refused, not dropped');
}));
