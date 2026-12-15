import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPrepRequests } from '../lib/prep-requests.mjs';

const EMPTY = { schema: 1, items: {} };
function withRoot(content, fn) {
  const root = mkdtempSync(join(tmpdir(), 'prep-req-'));
  try {
    mkdirSync(join(root, 'data'));
    if (content !== null) writeFileSync(join(root, 'data', 'prep-requests.json'), content);
    return fn(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('readPrepRequests: absent file gives an empty store', () => withRoot(null, (r) => assert.deepEqual(readPrepRequests(r), EMPTY)));
test('readPrepRequests: invalid JSON or another shape gives an empty store', () => {
  for (const c of ['{nope', '[]', '{"schema":2,"items":{}}', '{"schema":1,"items":[]}', 'null']) {
    withRoot(c, (r) => assert.deepEqual(readPrepRequests(r), EMPTY, c));
  }
});
test('readPrepRequests: valid entries are kept by tracker number, invalid ones dropped', () => {
  const doc = { schema: 1, items: {
    2: { requested_at: '2026-12-01T08:00:00Z' }, abc: { requested_at: '2026-12-01T08:00:00Z' },
    3: { requested_at: 'hier' }, 4: 'x', 5: { requested_at: '2026-12-02T09:30:00+01:00' },
  } };
  withRoot(JSON.stringify(doc), (r) => assert.deepEqual(readPrepRequests(r), { schema: 1, items: {
    2: { requested_at: '2026-12-01T08:00:00Z' }, 5: { requested_at: '2026-12-02T09:30:00+01:00' },
  } }));
});

import { readFileSync, readdirSync } from 'node:fs';
import { writePrepRequests, prepRequestsPath } from '../lib/prep-requests.mjs';

test('writePrepRequests: writes atomically and readPrepRequests reads it back', () => withRoot(null, (r) => {
  const reg = { schema: 1, items: { 4: { requested_at: '2026-12-01T08:00:00Z' } } };
  writePrepRequests(r, reg);
  assert.deepEqual(readPrepRequests(r), reg);
  assert.deepEqual(readdirSync(join(r, 'data')), ['prep-requests.json']);
  assert.ok(readFileSync(prepRequestsPath(r), 'utf8').endsWith('\n'));
}));
test('writePrepRequests: creates data/ when missing and refuses another shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'prep-req-'));
  try {
    writePrepRequests(root, { schema: 1, items: {} });
    assert.deepEqual(readPrepRequests(root), EMPTY);
    assert.throws(() => writePrepRequests(root, { schema: 2, items: {} }));
    assert.throws(() => writePrepRequests(root, null));
    assert.deepEqual(readdirSync(join(root, 'data')), ['prep-requests.json']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// force_unconfirmed (a dossier asked for an unconfirmed offer) is kept only as a strict boolean.
test('readPrepRequests: force_unconfirmed is kept when boolean, dropped otherwise (the entry stays)', () => {
  const doc = { schema: 1, items: {
    2: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: true },
    3: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: false },
    4: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: 'true' },
    5: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: 1 },
    6: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: null, other: 'x' },
  } };
  withRoot(JSON.stringify(doc), (r) => assert.deepEqual(readPrepRequests(r), { schema: 1, items: {
    2: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: true },
    3: { requested_at: '2026-12-01T08:00:00Z', force_unconfirmed: false },
    4: { requested_at: '2026-12-01T08:00:00Z' },
    5: { requested_at: '2026-12-01T08:00:00Z' },
    6: { requested_at: '2026-12-01T08:00:00Z' },
  } }));
});

test('readPrepRequests: force_url_key is kept only as a non-empty string', () => {
  const at = '2026-12-01T08:00:00Z';
  const doc = { schema: 1, items: {
    2: { requested_at: at, force_unconfirmed: true, force_url_key: 'indeed.com:0123456789abcdef' },
    3: { requested_at: at, force_unconfirmed: true, force_url_key: '' },
    4: { requested_at: at, force_unconfirmed: true, force_url_key: 42 },
    5: { requested_at: at, force_unconfirmed: true, force_url_key: ['indeed.com:x'] },
    6: { requested_at: at, force_url_key: null },
  } };
  withRoot(JSON.stringify(doc), (r) => assert.deepEqual(readPrepRequests(r), { schema: 1, items: {
    2: { requested_at: at, force_unconfirmed: true, force_url_key: 'indeed.com:0123456789abcdef' },
    3: { requested_at: at, force_unconfirmed: true },
    4: { requested_at: at, force_unconfirmed: true },
    5: { requested_at: at, force_unconfirmed: true },
    6: { requested_at: at },
  } }));
});
