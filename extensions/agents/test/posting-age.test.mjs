import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postedIndex, pipelinePosted, postingAge, atsOf } from '../lib/posting-age.mjs';

const TODAY = '2026-12-03';
const HEADER = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\tfingerprint\tposted_at';
const row = (url, posted) => [url, '2026-11-01', 'p', 'Dev', 'Acme', 'added', 'Paris', 'fp', posted].join('\t');
const scan = (...rows) => [HEADER, ...rows].join('\n') + '\n';

test('postedIndex: reads posted_at by header name, keyed by postingKey', () => {
  const idx = postedIndex(scan(row('https://x.teamtailor.com/jobs/1?utm_source=a', '2026-11-20')));
  assert.equal(idx.get([...idx.keys()][0]), '2026-11-20');
  assert.equal(idx.size, 1);
});

test('postedIndex: header order is honoured, empty posted_at skipped', () => {
  const content = 'posted_at\turl\n2026-11-02\thttps://jobs.lever.co/acme/abc\n\thttps://jobs.lever.co/acme/def\n';
  assert.equal(postedIndex(content).size, 1);
  assert.equal(postedIndex('').size, 0);
  assert.equal(postedIndex(null).size, 0);
});

test('pipelinePosted: byReport and byUrl from checked and unchecked lines', () => {
  const p = pipelinePosted([
    '## Pending',
    '- [ ] https://boards.greenhouse.io/acme/jobs/792 | Acme | Dev | Remote | posted: 2026-11-18',
    '- [x] #143 | https://jobs.lever.co/acme/789 | Acme | PM | 4.2/5 | posted: 2026-11-10',
    '- [x] #144 | https://jobs.lever.co/acme/790 | Acme | SA | 2.1/5',
  ].join('\n'));
  assert.equal(p.byReport.get(143).url, 'https://jobs.lever.co/acme/789');
  assert.equal(p.byReport.get(143).posted, '2026-11-10');
  assert.equal(p.byReport.get(144).posted, '');
  assert.equal(p.byUrl.size, 2);
});

const idx = postedIndex(scan(row('https://x.teamtailor.com/jobs/1', '2026-11-23')));
const noPipe = pipelinePosted('');

test('postingAge: scan-history wins, compared by key', () => {
  const r = postingAge({ urls: ['https://x.teamtailor.com/jobs/1?utm_source=a'], index: idx, pipeline: noPipe, evaluatedOn: '2026-12-01', today: TODAY });
  assert.deepEqual(r, { on: '2026-11-23', basis: 'publiee', days: 10 });
});

test('postingAge: scan-history via the pipeline line of reportNum', () => {
  const pipeline = pipelinePosted('- [x] #7 | https://x.teamtailor.com/jobs/1 | Acme | Dev | 4/5');
  const r = postingAge({ urls: [], reportNum: 7, index: idx, pipeline, today: TODAY });
  assert.equal(r.basis, 'publiee');
  assert.equal(r.days, 10);
});

test('postingAge: falls back to pipeline posted:, then evaluatedOn (vue)', () => {
  const pipeline = pipelinePosted('- [ ] https://jobs.lever.co/a/1 | A | D | R | posted: 2026-11-30');
  assert.deepEqual(postingAge({ urls: ['https://jobs.lever.co/a/1'], index: new Map(), pipeline, today: TODAY }),
    { on: '2026-11-30', basis: 'publiee', days: 3 });
  assert.deepEqual(postingAge({ urls: ['https://jobs.lever.co/zz'], evaluatedOn: '2026-11-28', index: new Map(), pipeline, today: TODAY }),
    { on: '2026-11-28', basis: 'vue', days: 5 });
});

test('postingAge: absurd dates are skipped, next source tried', () => {
  const bad = (d) => postedIndex(scan(row('https://jobs.lever.co/a/1', d)));
  for (const d of ['2027-01-01', 'hier', '2026-13-45', '']) {
    const r = postingAge({ urls: ['https://jobs.lever.co/a/1'], index: bad(d), evaluatedOn: '2026-12-02', today: TODAY });
    assert.deepEqual(r, { on: '2026-12-02', basis: 'vue', days: 1 }, d);
  }
});

test('postingAge: null when no source, or only unusable ones', () => {
  assert.equal(postingAge({ urls: ['https://jobs.lever.co/a/1'], index: new Map(), pipeline: noPipe, today: TODAY }), null);
  assert.equal(postingAge({ urls: [], today: TODAY }), null);
  assert.equal(postingAge({ urls: ['https://jobs.lever.co/a/1'], evaluatedOn: '2027-02-01', today: TODAY }), null);
  assert.equal(postingAge({ urls: ['https://jobs.lever.co/a/1'], evaluatedOn: 'bientot', today: TODAY }), null);
  assert.equal(postingAge({ urls: ['https://jobs.lever.co/a/1'], evaluatedOn: '2026-12-02', today: 'x' }), null);
});

test('postingAge: published today is 0 days', () => {
  assert.equal(postingAge({ urls: [], evaluatedOn: TODAY, today: TODAY }).days, 0);
});

test('atsOf: known hosts', () => {
  assert.equal(atsOf('https://acme.wd3.myworkdayjobs.com/en/x/job/1'), 'workday');
  assert.equal(atsOf('https://acme.myworkdaysite.com/recruiting/x'), 'workday');
  assert.equal(atsOf('https://jobs.smartrecruiters.com/Acme/1'), 'smartrecruiters');
  assert.equal(atsOf('https://acme.teamtailor.com/jobs/1'), 'teamtailor');
  assert.equal(atsOf('https://www.welcometothejungle.com/fr/companies/a/jobs/b'), 'wttj');
  assert.equal(atsOf('https://jobs.lever.co/acme/1'), 'lever');
  assert.equal(atsOf('https://boards.greenhouse.io/acme/jobs/1'), 'greenhouse');
  assert.equal(atsOf('https://job-boards.greenhouse.io/acme/jobs/1'), 'greenhouse');
  assert.equal(atsOf('https://jobs.ashbyhq.com/acme/1'), 'ashby');
  assert.equal(atsOf('https://apply.workable.com/acme/j/1'), 'workable');
});

test('atsOf: custom domains and junk are null', () => {
  assert.equal(atsOf('https://carrieres.exemple-test.fr/jobs/123'), null);
  assert.equal(atsOf('https://evil.test/?u=jobs.lever.co'), null);
  assert.equal(atsOf('https://jobs.lever.co.evil.test/x'), null);
  assert.equal(atsOf('javascript:alert(1)'), null);
  assert.equal(atsOf('pas une url'), null);
  assert.equal(atsOf(''), null);
  assert.equal(atsOf(null), null);
});
