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

const openDocs = async (docs) => {
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs } } });
  await p.page.evaluate(() => { CapData.start(() => {}); });
  return p;
};
const gen1 = () => ({
  'snapshot/apps-0': { generation: 'g', items: [{ num: 3, company: 'Co', status: 'Evaluated' }] },
  'snapshot/meta': { schema: 1, generation: 'g', generated_at: '2026-11-21T10:00:00Z', profile: {}, stats: {}, timeline: [], followups_due: [], companies: [], parts: ['snapshot/apps-0'] },
});
const sleep = (p, ms) => p.page.evaluate((ms) => new Promise((r) => setTimeout(r, ms)), ms);

test('double tap on status, note, why, retouche, valider and devalider writes one request and one wake', async () => {
  const p = await openDocs(gen1());
  try {
    await sleep(p, 100);
    const out = await p.page.evaluate(async () => {
      const two = (f) => Promise.all([CapWake.after(f(), document.body), CapWake.after(f(), document.body)]);
      const P = '2026-11-25T08:00:00Z';
      const r = [];
      r.push(await two(() => CapData.requestStatus(3, 'Applied')));
      r.push(await two(() => CapData.requestNote(3, 'une note')));
      r.push(await two(() => CapData.requestWhy(3, 'une raison')));
      r.push(await two(() => CapData.requestRetouche(3, 'un texte')));
      r.push(await two(() => CapData.requestValidate(3, P)));
      r.push(await two(() => CapData.requestUnvalidate(3)));
      return r.map(([a, b]) => a.id === b.id && a.woke && b.woke);
    });
    assert.deepEqual(out, Array(6).fill(true));
    assert.equal((await reqs(p)).length, 6);
    assert.equal((await sent(p)).length, 6);
    // valider -> devalider -> valider still writes three
    await p.page.evaluate(async () => { await CapData.requestValidate(3, '2026-11-25T08:00:00Z'); });
    assert.equal((await reqs(p)).length, 7);
    // different content is a new request
    await p.page.evaluate(async () => { await CapData.requestNote(3, 'autre note'); await CapData.requestStatus(3, 'Interview'); });
    assert.equal((await reqs(p)).length, 9);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('dedup: kit, remettre_url, analyser with new text; a request older than 60 s is not reused', async () => {
  const old = new Date(Date.now() - 61000).toISOString();
  const fresh = new Date(Date.now() - 5000).toISOString();
  const p = await openDocs({
    'requests/old-p': { type: 'preparer', ref: 7, created_at: old, state: 'pending' },
    'requests/new-p': { type: 'preparer', ref: 8, created_at: fresh, state: 'pending' },
  });
  try {
    await sleep(p, 100);
    const out = await p.page.evaluate(async () => {
      const k = await Promise.all([CapData.requestKit('mobility', 'Télétravail'), CapData.requestKit('mobility', 'Télétravail')]);
      const k2 = await CapData.requestKit('mobility', 'Sur site');
      const u = 'https://jobs.exemple.test/offre/9';
      const ru = await Promise.all([CapData.requestRemettreUrl(u), CapData.requestRemettreUrl(u)]);
      const a1 = await CapData.requestAnalyse(u);
      const a2 = await CapData.requestAnalyse(u);
      const a3 = await CapData.requestAnalyse(u, 'texte collé');
      const a4 = await CapData.requestAnalyse(u, 'texte collé');
      const old7 = await CapData.requestPrepare(7);
      const new8 = await CapData.requestPrepare(8);
      return { k: k[0].id === k[1].id, k2: k2.id !== k[0].id, ru: ru[0].id === ru[1].id, a2: a2.id === a1.id, a3: a3.id !== a1.id, a4: a4.id === a3.id, old7: old7.id !== 'old-p', new8: new8.id === 'new-p' };
    });
    assert.deepEqual(out, { k: true, k2: true, ru: true, a2: true, a3: true, a4: true, old7: true, new8: true });
    const rs = await reqs(p);
    assert.equal(rs.filter((r) => r.type === 'preparer').length, 3);
    assert.equal(rs.filter((r) => r.type === 'analyser').length, 2);
    assert.equal(rs.filter((r) => r.type === 'kit').length, 2);
    assert.equal(rs.filter((r) => r.type === 'remettre_url').length, 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an anchor already detached at the gesture falls back to the page', async () => {
  const p = await open();
  try {
    const out = await p.page.evaluate(() => {
      const b = document.createElement('button');
      document.body.append(b);
      b.remove(); // the row was repainted before the tap was handled
      return CapWake.after(CapData.requestRelance(2), b);
    });
    assert.equal(out.woke, true);
    const anchors = await p.page.evaluate(() => window.__calls.filter((c) => c.fn === 'anchorFor').map((c) => c.args[0]));
    assert.deepEqual(anchors, ['main']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('the anchor is taken at the gesture, before the write lands; the wake follows the write', async () => {
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: {}, writeLatencyMs: 150 } } });
  try {
    await p.page.evaluate(() => { CapData.start(() => {}); });
    const out = await p.page.evaluate(() => {
      const b = document.createElement('button');
      document.body.append(b);
      const r = CapWake.after(CapData.requestPrepare(3), b);
      b.remove(); // repainted after the tap: the anchor was asked for the button itself
      return r;
    });
    assert.equal(out.woke, true);
    const calls = await p.page.evaluate(() => window.__calls.map((c) => `${c.fn}${c.fn.startsWith('doc.set') ? ':' + c.args[0].split('/')[0] : ''}`));
    const at = (name) => calls.indexOf(name);
    assert.ok(at('anchorFor') >= 0 && at('doc.set.done:requests') >= 0, calls.join(' '));
    assert.ok(at('anchorFor') < at('doc.set.done:requests'), `anchorFor before the write landed: ${calls.join(' ')}`);
    assert.ok(at('doc.set.done:requests') < at('sendToClaude'), `the wake after the write: ${calls.join(' ')}`);
    assert.equal(calls.filter((c) => c === 'sendToClaude').length, 1);
    const anchors = await p.page.evaluate(() => window.__calls.filter((c) => c.fn === 'anchorFor').map((c) => c.args[0]));
    assert.deepEqual(anchors, ['button']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});
