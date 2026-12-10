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
