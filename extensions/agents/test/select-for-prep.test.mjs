import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, cpSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { selectForPrep, selectLetters, selectWhyMissing, loadInput } from '../select-for-prep.mjs';
import { postingKey } from '../../../url-key.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = join(HERE, 'fixtures', 'root');
const REPO = resolve(HERE, '..', '..', '..');
const CLI = 'extensions/agents/select-for-prep.mjs';

const row = (num, over = {}) => ({
  num, status: 'Evaluated', score: 4.2, company: `Entreprise ${num}`, role: `Poste ${num}`,
  url: `https://jobs.example/offres/${num}`, report_num: num, ...over,
});
const store = (dossiers = {}) => ({ schema: 1, dossiers });
const pick = (c) => c.num;

test('selectForPrep keeps only Evaluated rows scored 4.0 or more, and lists no other status', () => {
  const rows = [
    row(1, { score: 4.0 }),
    row(2, { score: 3.9 }),
    row(3, { score: null }),
    row(4, { status: 'Applied', score: 4.8 }),
    row(5, { status: 'SKIP', score: 4.5 }),
    row(6, { status: undefined }),
  ];
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 10 });
  assert.deepEqual(r.candidates.map(pick), [1]);
  assert.deepEqual(r.skipped.map((s) => s.num), [2, 3], 'Applied, SKIP and unknown-status rows are not listed');
  assert.ok(r.skipped.every((s) => typeof s.reason === 'string' && s.reason));
  assert.match(r.skipped.find((s) => s.num === 2).reason, /score/);
  assert.match(r.skipped.find((s) => s.num === 3).reason, /score/);
});

test('selectForPrep candidate shape is {num, report_num, company, role, score, url}', () => {
  const r = selectForPrep({ rows: [row(7, { score: 4.4 })], legitimacyByReport: new Map([[7, 'High Confidence']]), store: store(), max: 3 });
  assert.deepEqual(r, {
    candidates: [{ num: 7, report_num: 7, company: 'Entreprise 7', role: 'Poste 7', score: 4.4, url: 'https://jobs.example/offres/7' }],
    skipped: [],
  });
});

test('selectForPrep excludes Suspicious legitimacy, keeps the other tiers and an unknown one', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const legitimacyByReport = new Map([[1, 'Suspicious'], [2, 'Proceed with Caution'], [3, 'High Confidence']]);
  const r = selectForPrep({ rows, legitimacyByReport, store: store(), max: 10 });
  assert.deepEqual(r.candidates.map(pick), [2, 3, 4]);
  assert.deepEqual(r.skipped, [{ num: 1, reason: 'legitimacy Suspicious' }]);
});

test('selectForPrep skips a row with no evaluation report', () => {
  const r = selectForPrep({ rows: [row(1, { report_num: null })], legitimacyByReport: new Map(), store: store(), max: 3 });
  assert.deepEqual(r.candidates, []);
  assert.deepEqual(r.skipped.map((s) => s.num), [1]);
  assert.match(r.skipped[0].reason, /report/);
});

test('selectForPrep excludes pret and a_verifier dossiers, takes a_refaire ones back', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const s = store({ 1: { state: 'pret' }, 2: { state: 'a_verifier' }, 3: { state: 'a_refaire' } });
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: s, max: 10 });
  assert.deepEqual(r.candidates.map(pick), [3, 4]);
  assert.deepEqual(r.skipped.map((x) => x.num), [1, 2]);
  assert.match(r.skipped[0].reason, /ready|pret/);
  assert.match(r.skipped[1].reason, /review|a_verifier/);
});

test('selectForPrep sorts by score descending then number ascending, and cuts at max', () => {
  const rows = [row(5, { score: 4.2 }), row(2, { score: 4.2 }), row(9, { score: 4.9 }), row(1, { score: 4.0 }), row(3, { score: 4.5 })];
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 3 });
  assert.deepEqual(r.candidates.map(pick), [9, 3, 2]);
  assert.deepEqual(r.skipped.map((x) => x.num), [1, 5]);
  assert.ok(r.skipped.every((x) => /limit/.test(x.reason)));
  const none = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 0 });
  assert.deepEqual(none.candidates, []);
  assert.equal(none.skipped.length, 5);
});

test('selectForPrep treats a decorated Suspicious tier as Suspicious', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const legitimacyByReport = new Map([[1, '**Suspicious**'], [2, '⚠️ Suspicious'], [3, 'suspicious (2 signals)']]);
  const r = selectForPrep({ rows, legitimacyByReport, store: store(), max: 10 });
  assert.deepEqual(r.candidates.map(pick), [4]);
  assert.ok(r.skipped.every((x) => x.reason === 'legitimacy Suspicious'));
});

test('selectForPrep: dossiers prepared on the Paris day `today` count against max', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const prepared = (at) => ({ state: 'pret', prepared_at: at });
  const today = '2026-11-27';
  const s = store({
    10: prepared('2026-11-27T06:40:00Z'),
    11: prepared('2026-11-26T23:30:00Z'), // 00:30 on the 27th in Paris: today
    12: prepared('2026-11-26T22:30:00Z'), // 23:30 on the 26th in Paris: yesterday
    13: prepared('2026-11-26T07:50:00Z'), // yesterday
  });
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: s, max: 3, today });
  assert.deepEqual(r.candidates.map(pick), [1]);
  assert.deepEqual(r.skipped.map((x) => x.num), [2, 3, 4]);
  assert.ok(r.skipped.every((x) => /limit/.test(x.reason)));

  const yesterday = store({ 12: prepared('2026-11-26T22:30:00Z'), 13: prepared('2026-11-26T07:50:00Z') });
  assert.equal(selectForPrep({ rows, legitimacyByReport: new Map(), store: yesterday, max: 3, today }).candidates.length, 3);

  const many = store({ 10: prepared('2026-11-27T06:40:00Z'), 11: prepared('2026-11-27T07:00:00Z'), 14: prepared('2026-11-27T08:00:00Z'), 15: prepared('2026-11-27T09:00:00Z') });
  const none = selectForPrep({ rows, legitimacyByReport: new Map(), store: many, max: 3, today });
  assert.deepEqual(none.candidates, [], 'the cap never goes below 0');
  assert.equal(none.skipped.length, 4);

  assert.equal(selectForPrep({ rows, legitimacyByReport: new Map(), store: s, max: 3 }).candidates.length, 3, 'no today: nothing counted');
});

test('selectForPrep refuses an invalid max or today', () => {
  const args = { rows: [row(1)], legitimacyByReport: new Map(), store: store() };
  assert.throws(() => selectForPrep({ ...args, max: -1 }), TypeError);
  assert.throws(() => selectForPrep({ ...args, max: 1.5 }), TypeError);
  assert.throws(() => selectForPrep({ ...args, max: '3' }), TypeError);
  assert.throws(() => selectForPrep({ ...args, today: '27/11/2026' }), TypeError);
});

test('selectForPrep: max defaults to 3', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  assert.equal(selectForPrep({ rows, legitimacyByReport: new Map(), store: store() }).candidates.length, 3);
});

test('selectForPrep lists skipped rows by number', () => {
  const rows = [row(8, { score: 3 }), row(9), row(2, { status: 'Applied' }), row(4), row(5), row(6)];
  const r = selectForPrep({ rows, legitimacyByReport: new Map([[9, 'Suspicious']]), store: store(), max: 2 });
  assert.deepEqual(r.candidates.map(pick), [4, 5]);
  assert.deepEqual(r.skipped.map((x) => x.num), [6, 8, 9]);
});

test('selectLetters returns dossiers whose letter is a_completer with a filled why', () => {
  const s = store({
    1: { state: 'pret', letter: { state: 'a_completer', why: 'Raison.', why_at: '2026-11-27T08:00:00Z', pdf: null } },
    2: { state: 'pret', letter: { state: 'a_completer', why: null, why_at: null, pdf: null } },
    3: { state: 'pret', letter: { state: 'prete', why: 'Raison.', why_at: '2026-11-27T08:00:00Z', pdf: 'output/l.pdf' } },
    4: { state: 'pret' },
    10: { state: 'a_refaire', letter: { state: 'a_completer', why: 'Autre raison.', why_at: '2026-11-27T08:00:00Z', pdf: null } },
    5: { state: 'pret', letter: { state: 'a_completer', why: '   ', why_at: null, pdf: null } },
  });
  assert.deepEqual(selectLetters(s), [1, 10]);
  assert.deepEqual(selectLetters(store()), []);
});

test('selectWhyMissing: ready dossiers still Evaluated whose letter waits for a why nobody gave', () => {
  const blank = { state: 'a_completer', why: null, why_at: null, pdf: null };
  const s = store({
    1: { state: 'pret', letter: blank },
    2: { state: 'pret', letter: { ...blank, why: 'Raison.', why_at: '2026-11-27T08:00:00Z' } },
    3: { state: 'a_refaire', letter: blank },
    4: { state: 'pret', letter: blank },
    5: { state: 'pret', letter: { ...blank, why: '  ' } },
    6: { state: 'pret', letter: { state: 'prete', why: null, why_at: null, pdf: 'output/l.pdf' } },
  });
  const status = new Map([[1, 'Evaluated'], [2, 'Evaluated'], [3, 'Evaluated'], [4, 'Applied'], [5, 'Evaluated'], [6, 'Evaluated']]);
  assert.deepEqual(selectWhyMissing(s, status), [1, 5]);
  assert.deepEqual(selectWhyMissing(store(), status), []);
});

const run = (args, root = FIXTURE_ROOT) => execFileSync('node', [CLI, ...args], {
  cwd: REPO,
  env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_DATA_DIR: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
}).toString();

test('CLI with CAREER_OPS_ROOT=<fixtures> prints a valid JSON selection', () => {
  const out = JSON.parse(run([]));
  assert.deepEqual(out.candidates, [{
    num: 1, report_num: 1, company: 'Altair Conseil', role: 'Chef de projet data', score: 4.6,
    url: 'https://jobs.altair-conseil.example/offres/chef-de-projet-data', requested: false,
  }]);
  assert.deepEqual(out.skipped.map((s) => s.num), [2, 3, 4, 6], 'row 5 (Applied) is not listed');
  assert.equal(out.skipped[0].reason, 'legitimacy Suspicious');
  assert.match(out.skipped[1].reason, /ready/);
  assert.match(out.skipped[2].reason, /score/);
  assert.match(out.skipped[3].reason, /report/);
});

test('CLI --max 0 cuts every candidate', () => {
  const out = JSON.parse(run(['--max', '0']));
  assert.deepEqual(out.candidates, []);
  assert.match(out.skipped.find((s) => s.num === 1).reason, /limit/);
});

test('CLI --letters prints {letters:[num…]}', () => {
  assert.deepEqual(JSON.parse(run(['--letters'])), { letters: [3] });
});

test('CLI --why-missing prints {why_missing:[num…]} from the tracker statuses and the store', () => {
  assert.deepEqual(JSON.parse(run(['--why-missing'])), { why_missing: [] }, 'fixture: #1 is a_refaire, #3 has its why');
  withRoot((root) => {
    const p = join(root, 'data', 'dossiers.json');
    const st = JSON.parse(readFileSync(p, 'utf8'));
    st.dossiers['3'].letter = { state: 'a_completer', why: null, why_at: null, pdf: null };
    writeFileSync(p, JSON.stringify(st));
    assert.deepEqual(JSON.parse(run(['--why-missing'], root)), { why_missing: [3] });
  });
});

test('CLI: a bad argument or a corrupt data/dossiers.json exits non-zero', () => {
  assert.throws(() => run(['--max', 'trois']), (e) => e.status === 1 && /Usage/.test(e.stderr.toString()));
  assert.throws(() => run(['--bogus']), (e) => e.status === 1);
  const dir = mkdtempSync(join(tmpdir(), 'agents-select-'));
  try {
    const root = join(dir, 'root');
    cpSync(FIXTURE_ROOT, root, { recursive: true });
    writeFileSync(join(root, 'data', 'dossiers.json'), '{"schema": 1, "dossiers": ');
    assert.throws(() => run([], root), (e) => e.status === 1 && /dossiers\.json/.test(e.stderr.toString()));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI with an empty data root prints an empty selection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agents-select-'));
  try {
    assert.deepEqual(JSON.parse(run([], dir)), { candidates: [], skipped: [] });
    assert.deepEqual(JSON.parse(run(['--letters'], dir)), { letters: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Runs fn(root) on a temp copy of the fixture root.
function withRoot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'agents-select-'));
  try {
    const root = join(dir, 'root');
    cpSync(FIXTURE_ROOT, root, { recursive: true });
    return fn(root);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const edit = (file, from, to) => {
  const before = readFileSync(file, 'utf8');
  assert.ok(before.includes(from), `fixture text not found: ${from}`);
  writeFileSync(file, before.replace(from, to));
};

test('CLI treats any Legitimacy value that mentions suspicious as Suspicious', () => {
  for (const value of ['suspicious — two signals (Block G)', '**Suspicious**', '⚠️ Suspicious', 'Likely SUSPICIOUS (2 signals)']) {
    withRoot((root) => {
      edit(join(root, 'reports', '002-brume-studio.md'), '**Legitimacy:** Suspicious', `**Legitimacy:** ${value}`);
      const out = JSON.parse(run([], root));
      assert.deepEqual(out.skipped.find((s) => s.num === 2), { num: 2, reason: 'legitimacy Suspicious', requested: false }, value);
      assert.deepEqual(out.candidates.map(pick), [1]);
    });
  }
});

test('CLI skips a row whose linked report file does not exist', () => withRoot((root) => {
  edit(join(root, 'data', 'applications.md'), '| 4.1/5 | Evaluated | ❌ | — |', '| 4.1/5 | Evaluated | ❌ | [7](reports/007-fjord-mobilite.md) |');
  const out = JSON.parse(run([], root));
  assert.deepEqual(out.skipped.find((s) => s.num === 6), { num: 6, reason: 'no evaluation report', requested: false });
  assert.deepEqual(out.candidates.map(pick), [1]);
}));

test('CLI keeps only an https:// URL from the report', () => withRoot((root) => {
  edit(join(root, 'reports', '001-altair-conseil.md'), '**URL:** https://', '**URL:** http://');
  assert.equal(JSON.parse(run([], root)).candidates[0].url, null);
}));

test('CLI with a dossier prepared today (Paris) counts it against --max', () => withRoot((root) => {
  const file = join(root, 'data', 'dossiers.json');
  const s = JSON.parse(readFileSync(file, 'utf8'));
  s.dossiers['3'].prepared_at = new Date().toISOString();
  writeFileSync(file, JSON.stringify(s));
  assert.deepEqual(JSON.parse(run(['--max', '1'], root)).candidates, []);
  assert.deepEqual(JSON.parse(run(['--max', '2'], root)).candidates.map(pick), [1]);
}));

// ---- final wave F4 (ruling R15): an aggregator listing is unconfirmed at the employer, never prepared ----
test('selectForPrep skips a row whose URL is an aggregator listing (unconfirmed at employer)', () => {
  const rows = [row(1, { url: 'https://www.linkedin.com/jobs/view/4000000001' }), row(2), row(3, { url: null })];
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 10 });
  assert.deepEqual(r.candidates.map(pick), [2, 3]);
  assert.deepEqual(r.skipped, [{ num: 1, reason: 'unconfirmed at employer' }]);
});

test('CLI skips a row whose report URL is an aggregator listing', () => withRoot((root) => {
  edit(join(root, 'reports', '001-altair-conseil.md'), '**URL:** https://jobs.altair-conseil.example/offres/chef-de-projet-data', '**URL:** https://www.linkedin.com/jobs/view/4000000001');
  const out = JSON.parse(run([], root));
  assert.deepEqual(out.skipped.find((s) => s.num === 1), { num: 1, reason: 'unconfirmed at employer', requested: false });
  assert.deepEqual(out.candidates, []);
}));

test('CLI prefers the report URL: an employer report URL beats an aggregator tracker URL', () => withRoot((root) => {
  const file = join(root, 'data', 'applications.md');
  const lines = readFileSync(file, 'utf8').split('\n').map((l) => {
    if (l.startsWith('| # |')) return `${l} URL |`;
    if (l.startsWith('|---')) return `${l}-----|`;
    if (l.startsWith('| 1 |')) return `${l} https://www.linkedin.com/jobs/view/4000000001 |`;
    if (l.startsWith('| ')) return `${l}  |`;
    return l;
  });
  writeFileSync(file, lines.join('\n'));
  const out = JSON.parse(run([], root));
  const c1 = out.candidates.find((c) => c.num === 1);
  assert.ok(c1, JSON.stringify(out));
  assert.equal(c1.url, 'https://jobs.altair-conseil.example/offres/chef-de-projet-data');
}));

// --- « Préparer le dossier » requests come first, within the daily cap ---
const req = (...pairs) => new Map(pairs);

test('selectForPrep puts a requested 3.7 row before an unrequested 4.6 row and flags both', () => {
  const rows = [row(1, { score: 4.6 }), row(2, { score: 3.7 })];
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 5, requested: req([2, '2026-12-03T08:00:00Z']) });
  assert.deepEqual(r.candidates.map(pick), [2, 1]);
  assert.deepEqual(r.candidates.map((c) => c.requested), [true, false]);
});

test('selectForPrep orders requested rows by requested_at ascending, ties by number', () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const requested = req([3, '2026-12-03T09:00:00Z'], [2, '2026-12-03T08:00:00Z'], [4, '2026-12-03T09:00:00Z']);
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 10, requested });
  assert.deepEqual(r.candidates.map(pick), [2, 3, 4, 1]);
});

test('selectForPrep keeps every other exclusion for a requested row, with the same reason', () => {
  const rows = [
    row(1, { score: 3.5 }), // suspicious
    row(2, { score: 3.5, url: 'https://www.linkedin.com/jobs/view/123' }), // aggregator
    row(3, { score: 3.5, report_num: null }), // unrelated: no report
    row(4, { score: 3.5 }), // pret
    row(5, { score: 3.5 }), // a_verifier
    row(6, { score: null }), // no score
  ];
  const requested = req(...rows.map((r) => [r.num, '2026-12-03T08:00:00Z']));
  const st = store({ 4: { state: 'pret' }, 5: { state: 'a_verifier' } });
  const legit = new Map([[1, 'Suspicious']]);
  const base = selectForPrep({ rows: rows.map((r) => ({ ...r, score: 4.5 === 0 ? 0 : (r.score === null ? null : 4.5) })), legitimacyByReport: legit, store: st, max: 10 });
  const r = selectForPrep({ rows, legitimacyByReport: legit, store: st, max: 10, requested });
  assert.deepEqual(r.candidates, []);
  assert.deepEqual(r.skipped.map(({ num, reason }) => ({ num, reason })), base.skipped);
  assert.ok(r.skipped.every((s) => s.requested === true));
});

test('selectForPrep applies the daily cap to requests: one of two passes, the other carries the limit reason', () => {
  const rows = [row(1, { score: 3.6 }), row(2, { score: 3.8 })];
  const now = '2026-12-03T10:00:00Z';
  const st = store({ 8: { prepared_at: now }, 9: { prepared_at: now } });
  const requested = req([1, '2026-12-03T08:00:00Z'], [2, '2026-12-03T09:00:00Z']);
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: st, max: 3, today: '2026-12-03', requested });
  assert.deepEqual(r.candidates.map(pick), [1]);
  assert.deepEqual(r.skipped, [{ num: 2, reason: 'daily limit reached (max 3, 2 already prepared today)', requested: true }]);
});

test('selectForPrep still skips an unrequested row below 4.0 when others are requested', () => {
  const rows = [row(1, { score: 3.7 }), row(2, { score: 3.7 })];
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 5, requested: req([1, '2026-12-03T08:00:00Z']) });
  assert.deepEqual(r.candidates.map(pick), [1]);
  assert.deepEqual(r.skipped, [{ num: 2, reason: 'score below 4.0', requested: false }]);
});

test('selectForPrep ignores a request on a row that is not Evaluated', () => {
  const r = selectForPrep({ rows: [row(1, { status: 'Applied', score: 3.0 })], legitimacyByReport: new Map(), store: store(), max: 5, requested: req([1, '2026-12-03T08:00:00Z']) });
  assert.deepEqual(r, { candidates: [], skipped: [] });
});

test('CLI reads data/prep-requests.json: a requested 3.6 row is selected with requested: true', () => withRoot((root) => {
  edit(join(root, 'data', 'applications.md'), '| 4.6/5 | Evaluated |', '| 3.6/5 | Evaluated |');
  const before = JSON.parse(run([], root));
  assert.deepEqual(before.candidates, []);
  assert.deepEqual(before.skipped.find((s) => s.num === 1), { num: 1, reason: 'score below 4.0', requested: false });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'prep-requests.json'), JSON.stringify({ schema: 1, items: { 1: { requested_at: '2026-12-03T08:00:00Z' } } }));
  const after = JSON.parse(run([], root));
  assert.deepEqual(after.candidates.map((c) => [c.num, c.requested]), [[1, true]]);
}));

test('selectForPrep: an ecarte or a_verifier row is skipped with its tri reason, even requested; garde and null keep it', () => {
  const rows = [row(1, { tri_verdict: 'ecarte' }), row(2, { tri_verdict: 'a_verifier' }), row(3, { tri_verdict: 'garde' }), row(4, { tri_verdict: null }), row(5)];
  const out = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 9 });
  assert.deepEqual(out.candidates.map(pick), [3, 4, 5]);
  assert.deepEqual(out.skipped, [{ num: 1, reason: 'tri ecarte' }, { num: 2, reason: 'tri a_verifier' }]);
  const req = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 9, requested: new Map([[1, '2026-12-01T08:00:00Z']]) });
  assert.equal(req.skipped.find((s) => s.num === 1).reason, 'tri ecarte');
});

test('loadInput attaches the effective verdict: the candidate override wins, a row with no item or verdict gets null', () => withRoot((root) => {
  mkdirSync(join(root, 'data'), { recursive: true });
  const tri = (verdict, par) => ({ tri: { verdict, par_candidat: par ? { verdict: par, at: '2026-12-02T08:00:00Z' } : null } });
  writeFileSync(join(root, 'data', 'cap-offres.json'), JSON.stringify({ schema: 1, items: {
    1: tri('ecarte', 'garde'), 2: tri('ecarte', null), 3: tri(null, null),
  } }));
  const { rows } = loadInput(root);
  const by = Object.fromEntries(rows.map((r) => [r.num, r.tri_verdict]));
  assert.equal(by[1], 'garde');
  assert.equal(by[2], 'ecarte');
  assert.equal(by[3], null);
  for (const r of rows) if (![1, 2, 3].includes(r.num)) assert.equal(r.tri_verdict, null);
}));

test('session dossiers do not use the routine cap', () => {
  const now = '2026-12-03T10:00:00Z';
  const st = store({
    5: { prepared_at: now, origin: 'cap-session' }, 6: { prepared_at: now, origin: 'cap-session' }, 7: { prepared_at: now, origin: 'cap-session' },
  });
  const r = selectForPrep({ rows: [row(1, { score: 4.2 })], legitimacyByReport: new Map(), store: st, max: 3, today: '2026-12-03' });
  assert.deepEqual(r.candidates.map(pick), [1]);
  const st2 = store({ 5: { prepared_at: now, origin: 'routine' }, 6: { prepared_at: now }, 7: { prepared_at: now, origin: 'cap-session' } });
  const r2 = selectForPrep({ rows: [row(1, { score: 4.2 }), row(2, { score: 4.1 })], legitimacyByReport: new Map(), store: st2, max: 3, today: '2026-12-03' });
  assert.deepEqual(r2.candidates.map(pick), [1]);
});

// --- --session: the Cap session's work (controller ruling R10) ---
test('selectForPrep session: only requested and a_refaire rows, no daily cap, same exclusions', () => {
  const now = '2026-12-03T10:00:00Z';
  const st = store({ 7: { prepared_at: now }, 8: { prepared_at: now }, 9: { prepared_at: now }, 4: { state: 'a_refaire' }, 5: { state: 'pret' } });
  const rows = [row(1, { score: 4.8 }), row(2, { score: 3.6 }), row(3, { score: 3.9 }), row(4, { score: 4.2 }), row(5, { score: 3.5 }), row(6, { score: 4.1 })];
  const legit = new Map([[6, 'Suspicious']]);
  const requested = req([2, '2026-12-03T08:00:00Z'], [3, '2026-12-03T09:00:00Z'], [5, '2026-12-01T08:00:00Z'], [6, '2026-12-03T07:00:00Z']);
  const routine = selectForPrep({ rows, legitimacyByReport: legit, store: st, max: 3, today: '2026-12-03', requested });
  assert.deepEqual(routine.candidates, [], 'the routine cap is used up');
  const r = selectForPrep({ rows, legitimacyByReport: legit, store: st, max: 3, today: '2026-12-03', requested, session: true });
  assert.deepEqual(r.candidates.map(pick), [2, 3, 4], 'requested by requested_at, then the retouche; 1 is not asked for');
  assert.deepEqual(r.candidates[0], { num: 2, report_num: 2, company: row(2).company, role: row(2).role, score: 3.6, url: row(2).url, requested: true });
  assert.equal(r.candidates[2].requested, false);
  assert.deepEqual(r.skipped, [{ num: 5, reason: 'dossier ready (pret)', requested: true }, { num: 6, reason: 'legitimacy Suspicious', requested: true }]);
});

test('CLI --session lists the requested rows with no cap; it refuses --max, --letters and --why-missing', () => withRoot((root) => {
  edit(join(root, 'data', 'applications.md'), '| 4.6/5 | Evaluated |', '| 3.6/5 | Evaluated |');
  writeFileSync(join(root, 'data', 'prep-requests.json'), JSON.stringify({ schema: 1, items: { 1: { requested_at: '2026-12-03T08:00:00Z' } } }));
  const out = JSON.parse(run(['--session'], root));
  assert.deepEqual(out.candidates, [{
    num: 1, report_num: 1, company: 'Altair Conseil', role: 'Chef de projet data', score: 3.6,
    url: 'https://jobs.altair-conseil.example/offres/chef-de-projet-data', requested: true,
  }]);
  assert.ok(out.skipped.every((s) => s.requested === true), 'unrequested rows are not listed');
  for (const args of [['--session', '--max', '3'], ['--session', '--letters'], ['--session', '--why-missing']]) {
    assert.throws(() => run(args, root), (e) => e.status === 1, args.join(' '));
  }
}));

// --- « Préparer quand même »: a requested aggregator listing the candidate chose to prepare anyway ---
const AGG = 'https://fr.indeed.com/viewjob?jk=0123456789abcdef';
const AGG_KEY = postingKey(AGG);
const forcedOf = (...nums) => new Map(nums.map((n) => [n, AGG_KEY]));

test('selectForPrep: a forced request skips only the aggregator check; its candidate carries unconfirmed: true', () => {
  const rows = [row(1, { url: AGG, score: 3.6 }), row(2, { url: AGG }), row(3)];
  const requested = req([1, '2026-12-03T08:00:00Z'], [2, '2026-12-03T09:00:00Z'], [3, '2026-12-03T10:00:00Z']);
  for (const session of [false, true]) {
    const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 5, requested, forced: forcedOf(1), session });
    assert.deepEqual(r.candidates.map(pick), [1, 3], `session ${session}`);
    assert.deepEqual(r.candidates[0], { num: 1, report_num: 1, company: row(1).company, role: row(1).role, score: 3.6, url: AGG, requested: true, unconfirmed: true });
    assert.equal(Object.hasOwn(r.candidates[1], 'unconfirmed'), false, 'a confirmed candidate has no unconfirmed field');
    assert.deepEqual(r.skipped, [{ num: 2, reason: 'unconfirmed at employer', requested: true }], 'not forced: excluded as before');
  }
});

test('selectForPrep: a forced request keeps every other exclusion, in the same order (tri ecarte, Suspicious, no report, pret)', () => {
  const rows = [
    row(1, { url: AGG, tri_verdict: 'ecarte' }),
    row(2, { url: AGG }),
    row(3, { url: AGG, report_num: null }),
    row(4, { url: AGG }),
    row(5, { url: AGG, score: null }),
  ];
  const requested = req(...rows.map((r) => [r.num, '2026-12-03T08:00:00Z']));
  const r = selectForPrep({
    rows, legitimacyByReport: new Map([[2, 'Suspicious']]), store: store({ 4: { state: 'pret' } }), max: 9, requested, forced: forcedOf(1, 2, 3, 4, 5),
  });
  assert.deepEqual(r.candidates, []);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['tri ecarte', 'legitimacy Suspicious', 'no evaluation report', 'dossier ready (pret)', 'no score']);
});

test('selectForPrep: forced on a row that was not requested, or with no aggregator URL, changes nothing', () => {
  const rows = [row(1, { url: AGG }), row(2)];
  const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 5, requested: req([2, '2026-12-03T08:00:00Z']), forced: forcedOf(1, 2) });
  assert.deepEqual(r.candidates.map(pick), [2]);
  assert.equal(Object.hasOwn(r.candidates[0], 'unconfirmed'), false);
  assert.deepEqual(r.skipped, [{ num: 1, reason: 'unconfirmed at employer', requested: false }]);
});

test('CLI (routine and --session) reads force_unconfirmed from data/prep-requests.json', () => withRoot((root) => {
  edit(join(root, 'reports', '001-altair-conseil.md'), '**URL:** https://jobs.altair-conseil.example/offres/chef-de-projet-data', `**URL:** ${AGG}`);
  const file = join(root, 'data', 'prep-requests.json');
  writeFileSync(file, JSON.stringify({ schema: 1, items: { 1: { requested_at: '2026-12-03T08:00:00Z' } } }));
  for (const args of [[], ['--session']]) {
    assert.deepEqual(JSON.parse(run(args, root)).skipped.find((s) => s.num === 1), { num: 1, reason: 'unconfirmed at employer', requested: true }, args.join(' '));
  }
  writeFileSync(file, JSON.stringify({ schema: 1, items: { 1: { requested_at: '2026-12-03T08:00:00Z', force_unconfirmed: 'yes' } } }));
  assert.equal(JSON.parse(run(['--session'], root)).skipped.find((s) => s.num === 1).reason, 'unconfirmed at employer', 'not a boolean: ignored');
  writeFileSync(file, JSON.stringify({ schema: 1, items: { 1: { requested_at: '2026-12-03T08:00:00Z', force_unconfirmed: true } } }));
  assert.equal(JSON.parse(run(['--session'], root)).skipped.find((s) => s.num === 1).reason, 'unconfirmed at employer', 'no force_url_key: not forced');
  writeFileSync(file, JSON.stringify({ schema: 1, items: { 1: { requested_at: '2026-12-03T08:00:00Z', force_unconfirmed: true, force_url_key: AGG_KEY } } }));
  for (const args of [[], ['--session']]) {
    const c = JSON.parse(run(args, root)).candidates.find((x) => x.num === 1);
    assert.ok(c, args.join(' '));
    assert.equal(c.unconfirmed, true);
    assert.equal(c.url, AGG);
  }
}));

// --- the forced flag is tied to the posting: force_url_key must be the key of the row's current URL ---
test('selectForPrep: forced only while the row URL has the stored key; a different URL or a missing key is excluded', () => {
  const OTHER = 'https://www.linkedin.com/jobs/view/4000000001';
  const rows = [row(1, { url: AGG }), row(2, { url: OTHER }), row(3, { url: AGG }), row(4, { url: AGG })];
  const requested = req(...rows.map((r) => [r.num, '2026-12-03T08:00:00Z']));
  const forced = new Map([[1, AGG_KEY], [2, AGG_KEY], [3, ''], [4, undefined]]);
  for (const session of [false, true]) {
    const r = selectForPrep({ rows, legitimacyByReport: new Map(), store: store(), max: 9, requested, forced, session });
    assert.deepEqual(r.candidates.map((c) => [c.num, c.unconfirmed]), [[1, true]], `session ${session}`);
    assert.deepEqual(r.skipped.map((s) => [s.num, s.reason]), [[2, 'unconfirmed at employer'], [3, 'unconfirmed at employer'], [4, 'unconfirmed at employer']]);
  }
});

test('CLI: a forced entry whose key names another posting does not carry over to the row now at that number', () => withRoot((root) => {
  edit(join(root, 'reports', '001-altair-conseil.md'), '**URL:** https://jobs.altair-conseil.example/offres/chef-de-projet-data', `**URL:** ${AGG}`);
  writeFileSync(join(root, 'data', 'prep-requests.json'), JSON.stringify({ schema: 1, items: {
    1: { requested_at: '2026-12-03T08:00:00Z', force_unconfirmed: true, force_url_key: postingKey('https://fr.indeed.com/viewjob?jk=fedcba9876543210') },
  } }));
  for (const args of [[], ['--session']]) {
    assert.deepEqual(JSON.parse(run(args, root)).skipped.find((s) => s.num === 1), { num: 1, reason: 'unconfirmed at employer', requested: true }, args.join(' '));
  }
}));
