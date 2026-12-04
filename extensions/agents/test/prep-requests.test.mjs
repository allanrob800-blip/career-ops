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
