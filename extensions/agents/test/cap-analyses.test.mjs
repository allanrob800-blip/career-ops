import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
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

// CLI extensions/agents/cap-analyses.mjs: the Cap session sets states and reads pending items without inline JS, and the
// posting URL and text reach its commands through files only.
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cap-analyses.mjs');
function cli(root, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, CAREER_OPS_ROOT: root }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
}
const ID_A = '0b4e1c2a-1111-4a4a-8888-aaaaaaaaaaaa';
const ID_B = '0b4e1c2a-2222-4a4a-8888-bbbbbbbbbbbb';
const ID_C = '0b4e1c2a-3333-4a4a-8888-cccccccccccc';
const REG = { schema: 1, items: {
  [ID_B]: item({ url: 'https://example.org/jobs/2', text: 'Texte collé\nsur deux lignes', requested_at: '2026-12-10T09:00:00Z' }),
  [ID_A]: item({ requested_at: '2026-12-10T08:00:00Z' }),
  [ID_C]: item({ url: 'https://example.org/jobs/3', state: 'faite', num: 9 }),
} };

test('cap-analyses CLI set: state, num and raison through the lib', () => withRoot(JSON.stringify(REG), (r) => {
  let res = cli(r, ['set', '--id', ID_A, '--state', 'en_cours']);
  assert.equal(res.code, 0);
  assert.deepEqual(res.out, { ok: true, id: ID_A, state: 'en_cours', num: null, raison: null });
  res = cli(r, ['set', '--id', ID_A, '--state', 'faite', '--num', '42']);
  assert.deepEqual([res.code, res.out.num], [0, 42]);
  res = cli(r, ['set', '--id', ID_B, '--state', 'texte_requis', '--raison', 'LinkedIn illisible : colle le texte']);
  assert.equal(res.code, 0);
  const doc = readCapAnalyses(r);
  assert.deepEqual([doc.items[ID_A].state, doc.items[ID_A].num], ['faite', 42]);
  assert.deepEqual([doc.items[ID_B].state, doc.items[ID_B].raison], ['texte_requis', 'LinkedIn illisible : colle le texte']);
  assert.equal(doc.items[ID_B].text, 'Texte collé\nsur deux lignes');
}));

test('cap-analyses CLI set refuses bad input with exit 1, file untouched', () => withRoot(JSON.stringify(REG), (r) => {
  const before = readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8');
  for (const args of [
    ['set', '--id', 'inconnu-123456', '--state', 'faite'],
    ['set', '--id', ID_A, '--state', 'finie'],
    ['set', '--id', ID_A],
    ['set', '--state', 'faite'],
    ['set', '--id', ID_A, '--state', 'faite', '--num', '0'],
    ['set', '--id', ID_A, '--state', 'faite', '--num', 'douze'],
    ['set', '--id', ID_A, '--state', 'refusee', '--raison', ''],
    ['set', '--id', ID_A, '--state', 'refusee', '--raison', 'deux\nlignes'],
    ['set', '--id', ID_A, '--state', 'refusee', '--raison', 'x'.repeat(201)],
    ['set', '--id', ID_A, '--state', 'faite', '--bogus', '1'],
    ['nope'],
  ]) {
    const res = cli(r, args);
    assert.equal(res.code, 1, args.join(' '));
    assert.equal(res.out.ok, false, args.join(' '));
    assert.ok(res.out.error);
  }
  assert.equal(readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8'), before);
}));

test('cap-analyses CLI refuses a damaged registry (exit 1), never rewrites it', () => withRoot('{nope', (r) => {
  for (const args of [['set', '--id', ID_A, '--state', 'faite'], ['list']]) {
    const res = cli(r, args);
    assert.equal(res.code, 1, args.join(' '));
    assert.equal(res.out.ok, false);
    assert.match(res.out.error, /data\/cap-analyses\.json/);
  }
  assert.equal(readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8'), '{nope');
}));

test('cap-analyses CLI list: ids, oldest first, filtered by state, no text on stdout', () => withRoot(JSON.stringify(REG), (r) => {
  let res = cli(r, ['list', '--state', 'en_attente']);
  assert.equal(res.code, 0);
  assert.deepEqual(res.out.items.map((i) => i.id), [ID_A, ID_B]);
  assert.deepEqual(res.out.items[1], { id: ID_B, url: 'https://example.org/jobs/2', state: 'en_attente', requested_at: '2026-12-10T09:00:00Z', num: null, raison: null, has_text: true });
  assert.ok(!JSON.stringify(res.out).includes('Texte collé'));
  res = cli(r, ['list']);
  assert.deepEqual(res.out.items.map((i) => i.id), [ID_C, ID_A, ID_B]);
  assert.equal(cli(r, ['list', '--state', 'perdue']).code, 1);
}));

test('cap-analyses CLI list --text-dir writes <id>.url and <id>.txt, paths in the JSON', () => withRoot(JSON.stringify(REG), (r) => {
  const dir = join(r, 'tmp-texts');
  const res = cli(r, ['list', '--state', 'en_attente', '--text-dir', dir]);
  assert.equal(res.code, 0);
  const [a, b] = res.out.items;
  assert.equal(a.text_file, null);
  assert.equal(a.url_file, join(dir, `${ID_A}.url`));
  assert.equal(readFileSync(a.url_file, 'utf8'), 'https://example.org/jobs/1');
  assert.equal(b.text_file, join(dir, `${ID_B}.txt`));
  assert.equal(readFileSync(b.text_file, 'utf8'), 'Texte collé\nsur deux lignes');
  assert.equal(readFileSync(b.url_file, 'utf8'), 'https://example.org/jobs/2');
  assert.ok(!existsSync(join(dir, `${ID_C}.url`)), 'only the listed items');
}));

test('cap-analyses CLI list --text-dir writes no file for an id that is not a plain name', () => {
  const doc = { schema: 1, items: { '../evil': item(), 'ok-id-1234': item({ text: 't' }) } };
  withRoot(JSON.stringify(doc), (r) => {
    const dir = join(r, 'tmp-texts');
    const res = cli(r, ['list', '--text-dir', dir]);
    assert.equal(res.code, 0);
    const evil = res.out.items.find((i) => i.id === '../evil');
    assert.deepEqual([evil.url_file, evil.text_file], [null, null]);
    assert.deepEqual(readdirSync(dir).sort(), ['ok-id-1234.txt', 'ok-id-1234.url']);
    assert.ok(!existsSync(join(r, 'evil.url')));
  });
});

// Fix round 1: a request id is page data, so a non-plain id never reaches a command; a crashed job never stays en_cours.
test('cap-analyses CLI set refuses an id that is not a plain name', () => {
  const doc = { schema: 1, items: { 'a;b$(x)': item() } };
  withRoot(JSON.stringify(doc), (r) => {
    const res = cli(r, ['set', '--id', 'a;b$(x)', '--state', 'refusee']);
    assert.equal(res.code, 1);
    assert.match(res.out.error, /--id/);
    assert.equal(readCapAnalyses(r).items['a;b$(x)'].state, 'en_attente');
  });
});

test('cap-analyses CLI list --refuse-unreadable sets refusee on items whose id is not a plain name', () => {
  const doc = { schema: 1, items: { '../evil': item({ requested_at: '2026-12-01T07:00:00Z' }), 'ok-id-1234': item({ url: 'https://example.org/jobs/2' }) } };
  withRoot(JSON.stringify(doc), (r) => {
    const res = cli(r, ['list', '--state', 'en_attente', '--refuse-unreadable']);
    assert.equal(res.code, 0);
    assert.deepEqual(res.out.items.map((i) => i.id), ['ok-id-1234']);
    assert.deepEqual(res.out.refused_unreadable, 1);
    const reg = readCapAnalyses(r);
    assert.deepEqual([reg.items['../evil'].state, reg.items['../evil'].raison], ['refusee', 'demande illisible']);
    assert.equal(reg.items['ok-id-1234'].state, 'en_attente');
    // without the flag, nothing is written
    const before = readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8');
    assert.equal(cli(r, ['list']).code, 0);
    assert.equal(readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8'), before);
  });
});

test('cap-analyses CLI reset-stale puts every en_cours item back to en_attente', () => {
  const doc = { schema: 1, items: {
    'id-a-1234': item({ state: 'en_cours' }), 'id-b-1234': item({ state: 'faite', num: 4 }), 'id-c-1234': item({ state: 'en_cours', raison: 'x' }),
  } };
  withRoot(JSON.stringify(doc), (r) => {
    const res = cli(r, ['reset-stale']);
    assert.deepEqual([res.code, res.out], [0, { ok: true, reset: ['id-a-1234', 'id-c-1234'] }]);
    const reg = readCapAnalyses(r);
    assert.deepEqual(['id-a-1234', 'id-b-1234', 'id-c-1234'].map((id) => reg.items[id].state), ['en_attente', 'faite', 'en_attente']);
    assert.equal(reg.items['id-c-1234'].raison, 'x');
    const before = readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8');
    assert.deepEqual(cli(r, ['reset-stale']).out, { ok: true, reset: [] });
    assert.equal(readFileSync(join(r, 'data', 'cap-analyses.json'), 'utf8'), before, 'nothing to reset: no write');
    assert.equal(cli(r, ['reset-stale', '--now', 'x']).code, 1);
  });
  withRoot(null, (r) => assert.deepEqual(cli(r, ['reset-stale']).out, { ok: true, reset: [] }));
  withRoot('{nope', (r) => assert.equal(cli(r, ['reset-stale']).code, 1));
});
