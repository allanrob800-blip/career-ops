import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const open = async (comments) => {
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: {} }, comments } });
  await p.page.evaluate(() => { CapData.start(() => {}); });
  return p;
};
const reqs = (p) => p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).docs.map((d) => ({ id: d.id, ...d.data() })));
const sent = (p) => p.page.evaluate(() => window.__sent);
const URL1 = 'https://jobs.exemple.test/offre/1';

test('wake sends the fixed text once', async () => {
  const p = await open();
  try {
    const out = await p.page.evaluate(() => CapWake.after(CapData.requestAnalyse('https://jobs.exemple.test/offre/1'), document.body));
    const rs = await reqs(p);
    assert.equal(rs.length, 1);
    assert.deepEqual(out, { id: rs[0].id, woke: true, reason: null });
    assert.deepEqual(await sent(p), ['Cap : nouvelle demande ' + rs[0].id]);
    assert.equal(await p.page.evaluate(() => CapWake.status()), 'available');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('double tap writes one request and one wake', async () => {
  const p = await open();
  try {
    const out = await p.page.evaluate(() => Promise.all([
      CapWake.after(CapData.requestAnalyse('https://jobs.exemple.test/offre/1'), document.body),
      CapWake.after(CapData.requestAnalyse('https://jobs.exemple.test/offre/1'), document.body),
    ]));
    assert.equal((await reqs(p)).length, 1);
    assert.equal(out[0].id, out[1].id);
    assert.equal((await sent(p)).length, 1);
    // same for a ref-based request
    await p.page.evaluate(() => Promise.all([CapWake.after(CapData.requestPrepare(3), document.body), CapWake.after(CapData.requestPrepare(3), document.body)]));
    assert.equal((await reqs(p)).length, 2);
    assert.equal((await sent(p)).length, 2);
  } finally { await p.close(); }
});

test('wake falls back without a second request', async () => {
  for (const comments of [{ can: 'no_session' }, { can: 'available', fail: 'claude_unavailable' }, { can: 'available', fail: 'consent_required' }, { nullNs: true }]) {
    const p = await open(comments);
    try {
      const out = await p.page.evaluate(() => CapWake.after(CapData.requestRelance(2), document.body));
      const rs = await reqs(p);
      assert.equal(rs.length, 1, JSON.stringify(comments));
      assert.equal(out.woke, false);
      assert.equal(out.id, rs[0].id);
      assert.ok(out.reason);
      assert.deepEqual(await sent(p), []);
      if (comments.nullNs) assert.equal(await p.page.evaluate(() => CapWake.status()), 'none');
      // a second tap does not write again nor call send again
      await p.page.evaluate(() => CapWake.after(CapData.requestRelance(2), document.body));
      assert.equal((await reqs(p)).length, 1);
      assert.equal(await p.page.evaluate(() => window.__calls.filter((c) => c.fn === 'sendToClaude').length), comments.can === 'no_session' || comments.nullNs ? 0 : 1);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('requestAnalyse validates https before writing', async () => {
  const p = await open();
  try {
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const [u, t] of [['http://a.test/x'], ['javascript:alert(1)'], ['https://a.test/x y'], ['https://a.test/x|y'], [`https://a.test/${'x'.repeat(500)}`], [''], [null],
        ['https://a.test/ok', 'x'.repeat(20001)], ['https://a.test/ok', 'a\u0007b'], ['https://a.test/ok', 12]]) {
        try { await CapData.requestAnalyse(u, t); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(10).fill('error'));
    assert.equal((await reqs(p)).length, 0);
    await p.page.evaluate(() => CapData.requestAnalyse('https://a.test/ok', 'ligne 1\n\tligne 2'));
    const [r] = await reqs(p);
    assert.deepEqual({ type: r.type, url: r.url, text: r.text, state: r.state }, { type: 'analyser', url: 'https://a.test/ok', text: 'ligne 1\n\tligne 2', state: 'pending' });
  } finally { await p.close(); }
});

test('requestKit writes key and value', async () => {
  const p = await open();
  try {
    const { id } = await p.page.evaluate(() => CapData.requestKit('notice', 'Un mois'));
    const rs = await reqs(p);
    assert.equal(rs.length, 1);
    assert.deepEqual({ id: rs[0].id, type: rs[0].type, key: rs[0].key, value: rs[0].value, state: rs[0].state }, { id, type: 'kit', key: 'notice', value: 'Un mois', state: 'pending' });
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const [k, v] of [['autre', 'x'], ['notice', ''], ['notice', 'a\nb'], ['mobility', 'x'.repeat(301)], ['mobility', 5]]) {
        try { await CapData.requestKit(k, v); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(5).fill('error'));
    assert.equal((await reqs(p)).length, 1);
  } finally { await p.close(); }
});
