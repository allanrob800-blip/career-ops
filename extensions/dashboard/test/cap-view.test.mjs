import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeDoublons, archive, triageDiscards, pendingKeys, scanIndex, keyOf } from '../lib/cap-view.mjs';

const NOW = new Date('2026-11-27T10:00:00Z');
const app = (num, status, extra = {}) => ({ num, status, url: `https://jobs.exemple.test/offre/${num}`, notes: '', date: '2026-11-20', last_change: null, tri: null, ...extra });
const nums = (apps) => apps.map((a) => a.num);

// ---- mergeDoublons ----
test('mergeDoublons: #5 « doublon de #3 », #3 Applied, #5 Evaluated -> one card #3 with sources #3 then #5', () => {
  const apps = [app(3, 'Applied'), app(4, 'Evaluated'), app(5, 'Evaluated', { notes: 'Fictive, doublon de #3' })];
  const out = mergeDoublons(apps, {});
  assert.deepEqual(nums(out), [3, 4]);
  assert.deepEqual(out[0].sources, [{ num: 3, url: 'https://jobs.exemple.test/offre/3' }, { num: 5, url: 'https://jobs.exemple.test/offre/5' }]);
  assert.equal(out[0].status, 'Applied');
  assert.equal('sources' in out[1], false, 'a card that absorbed nothing has no sources');
});

test('mergeDoublons: the most advanced status is kept, whichever row carries the note', () => {
  const out = mergeDoublons([app(3, 'Evaluated', { notes: 'republication de #007' }), app(7, 'Interview')], {});
  assert.deepEqual(nums(out), [7]);
  assert.deepEqual(out[0].sources.map((s) => s.num), [7, 3]);
});

test('mergeDoublons: equal statuses keep the smallest number; capItems doublon_de links too', () => {
  const out = mergeDoublons([app(9, 'Evaluated'), app(4, 'Evaluated')], { 9: { doublon_de: 4 } });
  assert.deepEqual(nums(out), [4]);
  assert.deepEqual(out[0].sources.map((s) => s.num), [4, 9]);
});

test('mergeDoublons: a cycle 3 <-> 5 gives one card', () => {
  const out = mergeDoublons([app(3, 'Evaluated', { notes: 'doublon de #5' }), app(5, 'Evaluated', { notes: 'doublon de #3' })], {});
  assert.deepEqual(nums(out), [3]);
  assert.deepEqual(out[0].sources.map((s) => s.num), [3, 5]);
});

test('mergeDoublons: a chain 7 -> 5 -> 3 gives one card, no row lost', () => {
  const apps = [app(3, 'Evaluated'), app(5, 'Evaluated', { notes: 'doublon de #3' }), app(7, 'Evaluated'), app(8, 'Applied')];
  const out = mergeDoublons(apps, { 7: { doublon_de: 5 } });
  assert.deepEqual(nums(out), [3, 8]);
  assert.deepEqual(out[0].sources.map((s) => s.num), [3, 5, 7]);
});

test('mergeDoublons: links to an unknown row or to itself change nothing; the status order is the spec one', () => {
  const out = mergeDoublons([app(2, 'Evaluated', { notes: 'doublon de #2, doublon de #99' })], { 2: { doublon_de: 42 } });
  assert.deepEqual(nums(out), [2]);
  assert.equal('sources' in out[0], false);
  const order = ['Offer', 'Interview', 'Assessment', 'Responded', 'Applied', 'Speculative', 'Evaluated', 'Rejected', 'Discarded', 'SKIP'];
  for (let i = 0; i < order.length - 1; i++) {
    const kept = mergeDoublons([app(1, order[i + 1]), app(2, order[i], { notes: 'doublon de #1' })], {});
    assert.equal(kept[0].num, 2, `${order[i]} > ${order[i + 1]}`);
  }
});

test('mergeDoublons: rows that only share a # are never folded nor dropped', () => {
  const apps = [app(3, 'Applied'), app(3, 'Evaluated'), app(4, 'Evaluated')];
  const out = mergeDoublons(apps, {});
  assert.deepEqual(out, apps);
  assert.ok(out.every((a) => !('sources' in a)));
  assert.deepEqual(mergeDoublons(apps, { 3: { doublon_de: null } }), apps);
});

test('mergeDoublons: with a duplicated #, an explicit link folds only the rows it names (the first row of a #)', () => {
  const a3 = app(3, 'Applied', { url: 'https://jobs.exemple.test/offre/3a' });
  const b3 = app(3, 'Evaluated', { url: 'https://jobs.exemple.test/offre/3b' });
  const out = mergeDoublons([a3, b3, app(4, 'Evaluated'), app(5, 'Evaluated', { notes: 'doublon de #3' })], {});
  assert.equal(out.length, 3, 'only #5 is absorbed');
  assert.deepEqual(out[0].sources, [{ num: 3, url: 'https://jobs.exemple.test/offre/3a' }, { num: 5, url: 'https://jobs.exemple.test/offre/5' }]);
  assert.deepEqual([out[1], out[2].num], [b3, 4]);
  // the second #3 row's own note links it; capItems['3'] belongs to the first #3 row only
  const out2 = mergeDoublons([a3, app(3, 'Evaluated', { notes: 'doublon de #4' }), app(4, 'Applied'), app(6, 'Evaluated')], { 3: { doublon_de: 6 } });
  assert.deepEqual(out2.map((a) => [a.num, a.status, (a.sources ?? []).map((x) => x.num)]), [[3, 'Applied', [3, 6]], [4, 'Applied', [4, 3]]]);
});

// ---- archive ----
test('archive: a Discarded row changed 31 days ago leaves, 29 days ago stays', () => {
  const out = archive([
    app(1, 'Discarded', { last_change: '2026-10-27' }),
    app(2, 'Discarded', { last_change: '2026-10-29' }),
    app(3, 'Rejected', { last_change: null, date: '2026-10-20' }), // no last change: the row date
    app(4, 'SKIP', { date: '2026-11-20' }),
    app(5, 'Applied', { last_change: '2026-01-01' }), // never archived
  ], NOW);
  assert.deepEqual(nums(out), [2, 4, 5]);
});

test('archive: an Evaluated row set aside (effective ecarte) 31 days ago leaves; kept or recent ones stay', () => {
  const out = archive([
    app(1, 'Evaluated', { tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-10-27T08:00:00.000Z' } }),
    app(2, 'Evaluated', { tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-11-20T08:00:00.000Z' } }),
    app(3, 'Evaluated', { tri: { verdict: 'garde', raison: null, par_candidat: false, at: '2026-09-01T08:00:00.000Z' } }),
    app(4, 'Evaluated', { tri: { verdict: 'ecarte', raison: null, par_candidat: true, at: '2026-10-01T08:00:00.000Z' } }),
    app(5, 'Evaluated', { tri: { verdict: 'ecarte', raison: null, par_candidat: false, at: null } }), // no date: stays
  ], NOW);
  assert.deepEqual(nums(out), [2, 3, 5]);
});

// ---- triageDiscards ----
const SCAN = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at\n'
  + 'https://jobs.exemple.test/offre/connue\t2026-11-20\texemple\tChargée de clientèle\tExemple SA\tskipped\tVilleville\tfp\t\n';
const LOG = [
  '2026-11-25T06:00:00.000Z\thttps://jobs.exemple.test/offre/connue\tHors famille : comptabilité',
  'ligne sans tabulation https://jobs.exemple.test/offre/x',
  'pas-une-date\thttps://jobs.exemple.test/offre/y\tRaison',
  '2026-11-25T06:00:00.000Z\tjavascript:alert(1)\tRaison',
  '2026-11-25T06:00:00.000Z\thttp://jobs.exemple.test/offre/http\tRaison',
  '2026-10-01T06:00:00.000Z\thttps://jobs.exemple.test/offre/ancienne\tTrop vieille',
  '2026-11-26T06:00:00.000Z\thttps://autre.exemple.test/annonce/9\tHors zone : Ville-Lointaine',
  '2026-11-24T06:00:00.000Z\thttps://jobs.exemple.test/offre/en-attente\tRaison',
  '2026-11-24T06:00:00.000Z\thttps://jobs.exemple.test/offre/suivie\tRaison',
  '2026-11-20T06:00:00.000Z\thttps://autre.exemple.test/annonce/9\tAncienne raison',
].join('\n');
const PIPE = '# Pipeline\n\n- [ ] https://jobs.exemple.test/offre/en-attente | Exemple | Poste\n- [x] https://jobs.exemple.test/offre/connue | Exemple | Déjà traitée\n';

test('triageDiscards: damaged lines are skipped, the rest is shown, newest first, one line per URL (the latest)', () => {
  const out = triageDiscards(LOG, SCAN, PIPE, [app(1, 'Applied', { url: 'https://jobs.exemple.test/offre/suivie' })], NOW);
  assert.deepEqual(out, [
    { url: 'https://autre.exemple.test/annonce/9', company: 'autre.exemple.test', role: null, raison: 'Hors zone : Ville-Lointaine', at: '2026-11-26T06:00:00.000Z' },
    { url: 'https://jobs.exemple.test/offre/connue', company: 'Exemple SA', role: 'Chargée de clientèle', raison: 'Hors famille : comptabilité', at: '2026-11-25T06:00:00.000Z' },
  ]);
});

test('triageDiscards: a URL already Pending or in the tracker is absent (compared by posting key)', () => {
  const log = '2026-11-25T06:00:00.000Z\thttps://boards.greenhouse.io/exemple/jobs/123456?gh_src=abc\tRaison\n'
    + '2026-11-25T06:00:00.000Z\thttps://jobs.exemple.test/offre/1?utm_source=x\tRaison\n';
  const pipe = '- [ ] https://boards.greenhouse.io/exemple/jobs/123456\n';
  assert.deepEqual(triageDiscards(log, '', pipe, [app(1, 'Evaluated')], NOW), []);
});

test('pendingKeys: both `- [ ]` and `- [!]` lines are pending, `- [x]` is not; scanIndex and keyOf are shared helpers', () => {
  const keys = pendingKeys('- [ ] https://jobs.exemple.test/offre/1 | A | B\n- [!] https://jobs.exemple.test/offre/2 — JD unavailable\n- [x] https://jobs.exemple.test/offre/3\n');
  assert.deepEqual([...keys].sort(), [keyOf('https://jobs.exemple.test/offre/1'), keyOf('https://jobs.exemple.test/offre/2')].sort());
  assert.deepEqual(scanIndex(SCAN).get(keyOf('https://jobs.exemple.test/offre/connue')), { company: 'Exemple SA', title: 'Chargée de clientèle' });
  const log = '2026-11-25T06:00:00.000Z\thttps://jobs.exemple.test/offre/2\tRaison\n';
  assert.deepEqual(triageDiscards(log, '', '- [!] https://jobs.exemple.test/offre/2 — JD unavailable\n', [], NOW), []);
});

test('triageDiscards: at most 50 entries, each text at most 120 characters, empty or absent inputs give []', () => {
  const lines = [];
  for (let i = 0; i < 60; i++) lines.push(`2026-11-${String(10 + (i % 15)).padStart(2, '0')}T06:00:00.000Z\thttps://jobs.exemple.test/offre/n${i}\t${'r'.repeat(300)}`);
  const scan = `url\ttitle\tcompany\n${lines.map((l, i) => `https://jobs.exemple.test/offre/n${i}\t${'t'.repeat(300)}\t${'c'.repeat(300)}`).join('\n')}\n`;
  const out = triageDiscards(lines.join('\n'), scan, '', [], NOW);
  assert.equal(out.length, 50);
  assert.ok(out.every((e, i) => i === 0 || e.at <= out[i - 1].at));
  assert.ok(out.every((e) => [...e.raison].length <= 120 && [...e.company].length <= 120 && [...e.role].length <= 120));
  assert.ok(out[0].raison.endsWith('…'));
  assert.deepEqual(triageDiscards('', '', '', [], NOW), []);
  assert.deepEqual(triageDiscards(undefined, undefined, undefined, undefined, NOW), []);
});
