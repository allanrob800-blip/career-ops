import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBilan } from '../lib/bilan.mjs';

const SCAN = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n' +
  'https://a.example/1\t2026-11-20\tp\tt\tc\tadded\n' + // outside (day 8)
  'https://a.example/2\t2026-11-21\tp\tt\tc\tadded\n' + // inside (day 1 of 7)
  'https://a.example/3\t2026-11-27\tp\tt\tc\tskipped_title\n';
const TRACKER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n' +
  '| 1 | 2026-11-27 | Acme | PM | 4.2/5 | Evaluated | ❌ | [001](r) | |\n| 2 | 2026-11-20 | Beta | AE | 4.5/5 | Evaluated | ❌ | [002](r) | |\n';
const NOW = new Date('2026-11-27T10:00:00+01:00');

test('bilan counts the 7 Paris days ending today', () => {
  const b = computeBilan({ scanHistoryContent: SCAN, trackerContent: TRACKER, routineAt: '2026-11-27T06:40:00Z', now: NOW });
  assert.deepEqual(b.semaine, { vues: 2, gardees: 1, evaluees: 1, retenues: 1 });
  assert.deepEqual(b.dernier_passage, { at: '2026-11-27T06:40:00Z', vues: 1, gardees: 0, evaluees: 1, retenues: 1 });
});

test('bilan without routine has no dernier_passage', () => {
  const b = computeBilan({ scanHistoryContent: SCAN, trackerContent: TRACKER, routineAt: null, now: NOW });
  assert.equal(b.dernier_passage, null);
  assert.equal(b.semaine.vues, 2);
});

test('bilan: score under 4.0 is evaluated but not retained; empty inputs give zeros', () => {
  const tr = TRACKER.replace('4.2/5', '3.9/5');
  assert.deepEqual(computeBilan({ scanHistoryContent: SCAN, trackerContent: tr, routineAt: null, now: NOW }).semaine,
    { vues: 2, gardees: 1, evaluees: 1, retenues: 0 });
  assert.deepEqual(computeBilan({ scanHistoryContent: '', trackerContent: '', routineAt: null, now: NOW }).semaine,
    { vues: 0, gardees: 0, evaluees: 0, retenues: 0 });
});

test('bilan: the routine day is a Paris day (late UTC evening is the next day)', () => {
  const scan = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\nhttps://a.example/9\t2026-11-28\tp\tt\tc\tadded\n';
  const b = computeBilan({ scanHistoryContent: scan, trackerContent: '', routineAt: '2026-11-27T23:30:00Z', now: new Date('2026-11-28T09:00:00+01:00') });
  assert.equal(b.dernier_passage.vues, 1);
});
