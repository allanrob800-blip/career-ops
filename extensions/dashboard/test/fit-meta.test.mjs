// snapshot/meta over its limit: the parts of it that grow with the data are trimmed, with a warning, before toDocs throws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitMeta, SHORT } from '../lib/fit-meta.mjs';
import { metaFits, toDocs } from '../lib/chunk.mjs';

const size = (v) => Buffer.byteLength(JSON.stringify(v));
const corr = (n, text = 'é'.repeat(200)) => ({
  id: `c-2026112${n}-fictif`, at: `2026-11-2${n}T08:00:00Z`, souci: 'routine_echec', cause: text, type: 'code', etat: 'en_service',
  pr: null, sha: 'abc1234', resume: text, rechute: false, pr_url: null,
});
// Newest first, as buildSnapshot sorts them.
const base = (corrections) => ({ schema: 1, generation: 'g', generated_at: '2026-11-27T10:00:00.000Z', followups_due: [], corrections, apps: [] });

test('fitMeta (M5): the oldest repairs leave snapshot/meta first, the newest stays', () => {
  const snap = base([7, 6, 5, 4, 3].map((n) => corr(n)));
  const max = size(base([corr(7), corr(6)])) + 400; // room for the shell of meta and two repairs, not five
  const warnings = [];
  assert.equal(metaFits(snap, max), false);
  fitMeta(snap, { maxBytes: max, warn: (m) => warnings.push(m) });
  assert.equal(metaFits(snap, max), true);
  assert.deepEqual(snap.corrections.map((c) => c.id), ['c-20261127-fictif', 'c-20261126-fictif']);
  assert.equal(snap.corrections[0].resume, 'é'.repeat(200), 'nothing shortened while dropping was enough');
  assert.deepEqual(warnings, ['c-20261123-fictif', 'c-20261124-fictif', 'c-20261125-fictif'].map((id) => `correction ${id}: left out of the snapshot (snapshot/meta too large)`));
  assert.doesNotThrow(() => toDocs(snap, max));
});

test('fitMeta (M5): with one repair left, its resume and cause are shortened; still too large, toDocs throws as before', () => {
  const snap = base([corr(7), corr(3)]);
  const max = size(base([corr(7, 'é'.repeat(SHORT))])) + 300;
  const warnings = [];
  fitMeta(snap, { maxBytes: max, warn: (m) => warnings.push(m) });
  assert.equal(snap.corrections.length, 1);
  const [c] = snap.corrections;
  assert.equal(c.id, 'c-20261127-fictif');
  assert.equal([...c.resume].length, SHORT);
  assert.equal([...c.cause].length, SHORT);
  assert.ok(c.resume.endsWith('…'));
  assert.equal(c.souci, 'routine_echec', 'souci is never shortened: the banner matches on it');
  assert.ok(warnings.some((m) => /correction c-20261127-fictif: resume and cause shortened/.test(m)));
  assert.equal(metaFits(snap, max), true);
  const tiny = base([corr(7)]);
  fitMeta(tiny, { maxBytes: 200 });
  assert.throws(() => toDocs(tiny, 200), /maxBytes/);
});

test('fitMeta: follow-up texts go first, the repairs are untouched when that is enough', () => {
  const snap = base([corr(7), corr(6)]);
  snap.followups_due = [{ num: 1, text: 'x'.repeat(5000) }, { num: 2 }];
  const max = size(base([corr(7), corr(6)])) + 400;
  fitMeta(snap, { maxBytes: max });
  assert.equal(snap.followups_due[0].text, undefined);
  assert.equal(snap.corrections.length, 2);
});
