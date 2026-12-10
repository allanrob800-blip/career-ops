import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCapAnalyses, writeCapAnalyses, setAnalyseState } from '../lib/cap-analyses.mjs';

const EMPTY = { schema: 1, items: {} };
const item = (extra = {}) => ({ url: 'https://example.org/jobs/1', text: null, requested_at: '2026-12-01T08:00:00Z', state: 'en_attente', num: null, raison: null, ...extra });
function withRoot(content, fn) {
  const root = mkdtempSync(join(tmpdir(), 'cap-ana-'));
  try {
    mkdirSync(join(root, 'data'));
    if (content !== null) writeFileSync(join(root, 'data', 'cap-analyses.json'), content);
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('readCapAnalyses: absent file gives an empty registry', () => withRoot(null, (r) => assert.deepEqual(readCapAnalyses(r), EMPTY)));
test('readCapAnalyses: unreadable file throws', () => {
  for (const c of ['{nope', '[]', '{"schema":2,"items":{}}', '{"schema":1,"items":[]}', 'null']) {
    withRoot(c, (r) => assert.throws(() => readCapAnalyses(r), undefined, c));
  }
});
test('readCapAnalyses: keeps valid items, drops malformed ones', () => {
  const doc = { schema: 1, items: { a: item({ text: 'x', state: 'faite', num: 12 }), b: item({ state: 'bogus' }), c: 'x', d: item({ requested_at: 'hier' }) } };
  withRoot(JSON.stringify(doc), (r) => assert.deepEqual(readCapAnalyses(r), { schema: 1, items: { a: item({ text: 'x', state: 'faite', num: 12 }) } }));
});
test('writeCapAnalyses writes atomically and round-trips', () => withRoot(null, (r) => {
  const doc = { schema: 1, items: { a: item() } };
  writeCapAnalyses(r, doc);
  assert.deepEqual(readCapAnalyses(r), doc);
  assert.deepEqual(readdirSync(join(r, 'data')), ['cap-analyses.json']);
  assert.throws(() => writeCapAnalyses(r, { schema: 2, items: {} }));
  assert.match(readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8'), /\n$/);
}));
test('setAnalyseState sets state, num and raison, keeps what is not given', () => {
  const doc = { schema: 1, items: { a: item() } };
  setAnalyseState(doc, 'a', { state: 'faite', num: 42 });
  assert.deepEqual([doc.items.a.state, doc.items.a.num, doc.items.a.raison], ['faite', 42, null]);
  setAnalyseState(doc, 'a', { state: 'refusee', raison: 'annonce fermée' });
  assert.deepEqual([doc.items.a.state, doc.items.a.num, doc.items.a.raison], ['refusee', 42, 'annonce fermée']);
  assert.throws(() => setAnalyseState(doc, 'zz', { state: 'faite' }));
  assert.throws(() => setAnalyseState(doc, 'a', { state: 'nope' }));
});
