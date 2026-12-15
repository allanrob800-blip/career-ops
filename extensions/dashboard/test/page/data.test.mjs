import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

// Task 3 layout: snapshot/meta + snapshot/{apps,offers,reports}-N parts sharing one generation.
function gen(g, n = 1) {
  const docs = {};
  const parts = [];
  const add = (kind, items) => { const p = `snapshot/${kind}-0`; parts.push(p); docs[p] = { generation: g, items }; };
  add('apps', Array.from({ length: n }, (_, i) => ({ num: i + 1, company: `Co${g}-${i}` })));
  add('offers', [{ url: `https://example.test/${g}` }]);
  add('reports', [{ num: 1, title: `R${g}` }]);
  docs['snapshot/meta'] = { schema: 1, generation: g, generated_at: `2026-11-2${g.slice(-1)}T10:00:00Z`, profile: {}, stats: {}, timeline: [], followups_due: [], companies: [], parts };
  return docs;
}
const metaOnly = (docs) => ({ 'snapshot/meta': docs['snapshot/meta'] });

async function open(fake, opts = {}) {
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: fake } }, ...opts });
  await p.page.evaluate(() => { window.__states = []; CapData.start((s) => window.__states.push(JSON.parse(JSON.stringify(s)))); });
  return p;
}
const last = (p) => p.page.evaluate(() => window.__states[window.__states.length - 1]);
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(r, 60)));
const writeDoc = (p, path, body) => p.page.evaluate(async ([path, body]) => (await (await claude.use('db')).doc(path).set(body)), [path, body]);

test('generation safety: new meta alone keeps old generation, complete parts switch', async () => {
  const g1 = gen('g1'), g2 = gen('g2', 2);
  const p = await open({ ...g1 });
  try {
    await settle(p);
    let s = await last(p);
    assert.equal(s.status, 'ok');
    assert.equal(s.snapshot.generation, 'g1');
    assert.equal(s.snapshot.apps.length, 1);
    assert.equal(s.synced_at, g1['snapshot/meta'].generated_at);
    await writeDoc(p, 'snapshot/meta', g2['snapshot/meta']);
    await settle(p);
    assert.equal((await last(p)).snapshot.generation, 'g1');
    for (const part of g2['snapshot/meta'].parts) { await writeDoc(p, part, g2[part]); await settle(p); }
    s = await last(p);
    assert.equal(s.snapshot.generation, 'g2');
    assert.equal(s.snapshot.apps.length, 2);
    assert.equal(s.snapshot.offers.length, 1);
    assert.equal(s.snapshot.reports[0].title, 'Rg2');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a half-written first generation: loading, then « incomplete » after 10 s, then ok once the parts arrive', async () => {
  const g1 = gen('g1');
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: metaOnly(g1) } } });
  try {
    await p.page.clock.install();
    await p.page.evaluate(() => { window.__states = []; CapData.start((s) => window.__states.push(JSON.parse(JSON.stringify(s)))); });
    await p.page.clock.runFor(500);
    assert.equal((await last(p)).status, 'loading');
    await p.page.clock.runFor(10000);
    const s = await last(p);
    assert.equal(s.status, 'incomplete');
    assert.equal(s.snapshot, null);
    assert.deepEqual(s.meta, { generated_at: g1['snapshot/meta'].generated_at, companies: [] });
    for (const part of g1['snapshot/meta'].parts) await writeDoc(p, part, g1[part]);
    await p.page.clock.runFor(100);
    assert.equal((await last(p)).status, 'ok');
  } finally { await p.close(); }
});

test('a sync cut short after a complete generation keeps showing that generation (never incomplete)', async () => {
  const g1 = gen('g1'), g2 = gen('g2');
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: { ...g1 } } } });
  try {
    await p.page.clock.install();
    await p.page.evaluate(() => { window.__states = []; CapData.start((s) => window.__states.push(JSON.parse(JSON.stringify(s)))); });
    await p.page.clock.runFor(500);
    await writeDoc(p, 'snapshot/meta', g2['snapshot/meta']);
    await p.page.clock.runFor(11000);
    const s = await last(p);
    assert.equal(s.status, 'ok');
    assert.equal(s.snapshot.generation, 'g1');
  } finally { await p.close(); }
});

test('empty database: status empty', async () => {
  const p = await open({});
  try {
    await settle(p);
    const s = await last(p);
    assert.equal(s.status, 'empty');
    assert.equal(s.snapshot, null);
    assert.deepEqual(s.prefs, { weekly_goal: 3, accent: 'bleu', reduced_motion: false });
  } finally { await p.close(); }
});

test('db null -> unavailable within 11 s (simulated clock); never-answering db too', async () => {
  for (const mode of ['null', 'hang']) {
    const p = await openPage(browser, { url: server.url, manualStart: true });
    try {
      await p.page.clock.install();
      await p.page.evaluate((mode) => {
        window.__states = [];
        const orig = claude.use.bind(claude);
        claude.use = (n) => (n === 'db' ? (mode === 'null' ? Promise.resolve(null) : new Promise(() => {})) : orig(n));
        CapData.start((s) => window.__states.push(s.status));
      }, mode);
      await p.page.clock.runFor(11000);
      const statuses = await p.page.evaluate(() => window.__states);
      assert.equal(statuses[statuses.length - 1], 'unavailable', mode);
      assert.equal(statuses[0], 'loading');
    } finally { await p.close(); }
  }
});

test('absent window.claude is treated as unavailable', async () => {
  const p = await openPage(browser, { url: server.url, manualStart: true });
  try {
    await p.page.evaluate(() => { delete window.claude; window.__states = []; CapData.start((s) => window.__states.push(s.status)); });
    await settle(p);
    assert.equal(await p.page.evaluate(() => window.__states.at(-1)), 'unavailable');
  } finally { await p.close(); }
});

// A complete generation whose apps carry statuses (rows 3 and 4 Applied, 5 Interview).
function withApps(apps) {
  return {
    'snapshot/meta': { schema: 1, generation: 'gs', generated_at: '2026-11-26T10:00:00Z', profile: {}, stats: {}, timeline: [], followups_due: [], companies: [], parts: ['snapshot/apps-gs-0'] },
    'snapshot/apps-gs-0': { generation: 'gs', items: apps },
  };
}
const APPS = [{ num: 3, company: 'Cobalt', status: 'Applied' }, { num: 4, company: 'Delta', status: 'Applied' }, { num: 5, company: 'Echo', status: 'Interview' }];

test('requestStatus writes a pending request; validation rejects bad input', async () => {
  const p = await open(withApps(APPS));
  try {
    await settle(p);
    await p.page.evaluate(() => CapData.requestStatus(3, 'Interview'));
    await p.page.evaluate(() => CapData.requestNote(4, 'Relancer vendredi'));
    const reqs = await p.page.evaluate(async () => {
      const q = await (await claude.use('db')).collection('requests').get();
      return q.docs.map((d) => ({ id: d.id, ...d.data() }));
    });
    assert.equal(reqs.length, 2);
    const st = reqs.find((r) => r.type === 'status');
    assert.match(st.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual({ ref: st.ref, from_status: st.from_status, to_status: st.to_status, state: st.state }, { ref: 3, from_status: 'Applied', to_status: 'Interview', state: 'pending' });
    assert.ok(!Number.isNaN(Date.parse(st.created_at)));
    const nt = reqs.find((r) => r.type === 'note');
    assert.deepEqual({ ref: nt.ref, note: nt.note, state: nt.state }, { ref: 4, note: 'Relancer vendredi', state: 'pending' });
    assert.ok(!('to_status' in nt) && !('note' in st));
    await settle(p);
    assert.equal((await last(p)).pending.length, 2);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const f of [() => CapData.requestStatus(0, 'Interview'), () => CapData.requestStatus(1.5, 'Interview'), () => CapData.requestStatus(1, 'Nope'),
        () => CapData.requestNote(1, ''), () => CapData.requestNote(1, ' \n\t '), () => CapData.requestNote(1, 'x'.repeat(501)), () => CapData.requestNote(1, 'a\u0007b'), () => CapData.requestNote('2', 'ok'),
        () => CapData.requestStatus(99, 'Interview')]) {
        try { await f(); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(9).fill('error'));
    assert.equal(await p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).size), 2);
  } finally { await p.close(); }
});

test('pending keeps pending + recent outcomes, drops old ones', async () => {
  const now = Date.now();
  const iso = (d) => new Date(now - d * 86400000).toISOString();
  const p = await open({
    'requests/a': { type: 'status', ref: 1, to_status: 'Applied', created_at: iso(0.1), state: 'pending' },
    'requests/b': { type: 'status', ref: 2, to_status: 'Offer', created_at: iso(2), state: 'applied', applied_at: iso(1.9) },
    'requests/c': { type: 'note', ref: 3, note: 'n', created_at: iso(3), state: 'rejected', reason: 'row not found', applied_at: null },
    'requests/d': { type: 'status', ref: 4, to_status: 'Offer', created_at: iso(20), state: 'applied', applied_at: iso(19) },
  });
  try {
    await settle(p);
    const s = await last(p);
    assert.deepEqual(s.pending.map((r) => r.state).sort(), ['applied', 'pending', 'rejected']);
    assert.equal(s.pending.find((r) => r.state === 'rejected').reason, 'row not found');
    assert.ok(!s.pending.some((r) => r.ref === 4));
  } finally { await p.close(); }
});

test('savePrefs merges, survives a new snapshot generation, uses set', async () => {
  const g1 = gen('g1'), g2 = gen('g2');
  const p = await open({ ...g1, 'settings/prefs': { weekly_goal: 3, accent: 'ocean', reduced_motion: true } });
  try {
    await settle(p);
    await p.page.evaluate(() => CapData.savePrefs({ weekly_goal: 4 }));
    for (const [path, body] of Object.entries(g2)) await writeDoc(p, path, body);
    await settle(p);
    const s = await last(p);
    assert.equal(s.snapshot.generation, 'g2');
    assert.deepEqual(s.prefs, { weekly_goal: 4, accent: 'ocean', reduced_motion: true });
    const calls = await p.page.evaluate(() => window.__calls.filter((c) => c.args[0] === 'settings/prefs' && /set|update/.test(c.fn)).map((c) => c.fn));
    assert.deepEqual(calls, ['doc.set']);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const v of [{ weekly_goal: 0 }, { weekly_goal: 'x' }, { reduced_motion: 'no' }, { accent: '' }, { other: 1 }]) {
        try { await CapData.savePrefs(v); out.push('ok'); } catch { out.push('error'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(5).fill('error'));
  } finally { await p.close(); }
});

test('savePrefs works when settings/prefs does not exist yet (defaults + partial)', async () => {
  const p = await open({});
  try {
    await settle(p);
    await p.page.evaluate(() => Promise.all([CapData.savePrefs({ weekly_goal: 5 }), CapData.savePrefs({ accent: 'ocean' })]));
    await settle(p);
    assert.deepEqual((await last(p)).prefs, { weekly_goal: 5, accent: 'ocean', reduced_motion: false });
  } finally { await p.close(); }
});

test('markHandled / handledIds: encoded doc id, raw id in body, one listener per query', async () => {
  const p = await open({});
  try {
    await settle(p);
    const raw = 'AAMk=ADB/x+y==';
    await p.page.evaluate((raw) => CapData.markHandled(raw), raw);
    await settle(p);
    const r = await p.page.evaluate(async () => {
      const q = await (await claude.use('db')).collection('handled').get();
      return { ids: q.docs.map((d) => d.id), body: q.docs[0].data(), set: [...CapData.handledIds()], subs: window.__calls.filter((c) => /onSnapshot/.test(c.fn)).map((c) => `${c.fn}:${c.args[0]}`) };
    });
    assert.deepEqual(r.ids, ['AAMk~3dADB~2fx~2by~3d~3d']);
    assert.equal(r.body.message_id, raw);
    assert.ok(!Number.isNaN(Date.parse(r.body.at)));
    assert.deepEqual(r.set, [raw]);
    assert.deepEqual(r.subs.sort(), ['collection.onSnapshot:handled', 'collection.onSnapshot:requests', 'collection.onSnapshot:snapshot', 'doc.onSnapshot:settings/prefs', 'doc.onSnapshot:settings/visite']);
    const long = await p.page.evaluate(() => { const a = CapData.encodeSeg('=' .repeat(100)), b = CapData.encodeSeg('=' .repeat(100)), c = CapData.encodeSeg('=' .repeat(101)); return { a, same: a === b, diff: a !== c, len: a.length }; });
    assert.ok(long.same && long.diff && long.len <= 200);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('fake db mirrors the real API: update on missing doc rejects, path grammar throws, scoped notifications', async () => {
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: {} } });
  try {
    const r = await p.page.evaluate(async () => {
      const db = await claude.use('db');
      const out = {};
      try { await db.doc('settings/prefs').update({ a: 1 }); out.upd = 'ok'; } catch (e) { out.upd = e.code; }
      for (const [k, f] of Object.entries({ odd: () => db.doc('snapshot'), even: () => db.collection('snapshot/meta'), chars: () => db.doc('handled/a=b'), dots: () => db.doc('handled/..') })) {
        try { f(); out[k] = 'ok'; } catch (e) { out[k] = e instanceof TypeError ? 'TypeError' : 'other'; }
      }
      let hits = 0;
      const un = db.collection('requests').onSnapshot(() => { hits++; });
      await new Promise((r) => setTimeout(r, 20));
      const base = hits;
      await db.doc('settings/prefs').set({ a: 1 });
      await db.doc('requests/x').set({ a: 1 });
      await new Promise((r) => setTimeout(r, 20));
      un();
      out.extra = hits - base;
      const ref = await db.collection('requests').add({ b: 1 });
      const s = await ref.get();
      out.add = [typeof s.data, s.exists, s.data().b, s.metadata.fromCache];
      const q = await db.collection('requests').get();
      out.q = [q.size, q.empty, typeof q.docChanges];
      return out;
    });
    assert.deepEqual(r, { upd: 'invalid_argument', odd: 'TypeError', even: 'TypeError', chars: 'TypeError', dots: 'TypeError', extra: 1, add: ['function', true, 1, false], q: [2, false, 'function'] });
  } finally { await p.close(); }
});

test('savePrefs before the first prefs delivery merges onto the stored doc', async () => {
  const stored = { weekly_goal: 7, accent: 'ocean', reduced_motion: true };
  const p = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: { 'settings/prefs': stored }, latencyMs: 200 } } });
  try {
    await p.page.evaluate(() => { window.__states = []; CapData.start((s) => window.__states.push(JSON.parse(JSON.stringify(s)))); });
    await p.page.evaluate(() => CapData.savePrefs({ reduced_motion: false }));
    const body = await p.page.evaluate(async () => (await (await claude.use('db')).doc('settings/prefs').get()).data());
    assert.deepEqual(body, { weekly_goal: 7, accent: 'ocean', reduced_motion: false });
    await p.page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    assert.deepEqual((await last(p)).prefs, body);
  } finally { await p.close(); }
});

test('from_status: the target of the row\'s latest pending status request, else the snapshot status', async () => {
  const p = await open({ ...withApps(APPS),
    'requests/old': { type: 'status', ref: 4, from_status: 'Applied', to_status: 'Responded', created_at: '2026-11-25T08:00:00Z', state: 'pending' },
    'requests/done': { type: 'status', ref: 4, from_status: 'Responded', to_status: 'Offer', created_at: '2026-11-25T09:00:00Z', state: 'applied', applied_at: '2026-11-25T10:00:00Z' },
  });
  try {
    await settle(p);
    // two requests in a row, without waiting for the listener: the second chains on the first
    await p.page.evaluate(() => Promise.all([CapData.requestStatus(3, 'Interview'), CapData.requestStatus(3, 'Offer')]));
    await p.page.evaluate(() => CapData.requestStatus(4, 'Interview'));
    await p.page.evaluate(() => CapData.requestStatus(5, 'Offer'));
    const reqs = await p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).docs.map((d) => d.data()));
    const mine = reqs.filter((r) => r.state === 'pending' && r.created_at > '2026-11-26').sort((a, b) => a.created_at.localeCompare(b.created_at) || a.to_status.localeCompare(b.to_status));
    const pairs = mine.map((r) => `${r.ref}:${r.from_status}>${r.to_status}`);
    assert.deepEqual(pairs.filter((x) => x.startsWith('3:')), ['3:Applied>Interview', '3:Interview>Offer']);
    assert.deepEqual(pairs.filter((x) => !x.startsWith('3:')), ['4:Responded>Interview', '5:Interview>Offer']);
    assert.equal(await p.page.evaluate(() => CapData.expectedStatus(3)), 'Offer');
    assert.equal(await p.page.evaluate(() => CapData.expectedStatus(99)), null);
  } finally { await p.close(); }
});

test('requestNote: a Return (or any whitespace run) becomes one space before the checks', async () => {
  const p = await open(withApps(APPS));
  try {
    await settle(p);
    await p.page.evaluate(() => CapData.requestNote(3, '  Relancer\nvendredi\r\n\tmerci  '));
    await p.page.evaluate(() => CapData.requestNote(3, `a${' '.repeat(600)}b`));
    const notes = await p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).docs.map((d) => d.data().note).sort());
    assert.deepEqual(notes, ['Relancer vendredi merci', 'a b']);
  } finally { await p.close(); }
});

test('weekly_goal is kept within 1-10, like the settings screen', async () => {
  const p = await open({ ...withApps(APPS), 'settings/prefs': { weekly_goal: 50, accent: 'corail', reduced_motion: false } });
  try {
    await settle(p);
    assert.equal((await last(p)).prefs.weekly_goal, 10);
    const r = await p.page.evaluate(async () => {
      const out = [];
      for (const v of [11, 10, 1]) { try { await CapData.savePrefs({ weekly_goal: v }); out.push('ok'); } catch { out.push('error'); } }
      return out;
    });
    assert.deepEqual(r, ['error', 'ok', 'ok']);
  } finally { await p.close(); }
});

// ---- Task 5: why / retouche requests; proposals and unknown part kinds in the snapshot ----
test('requestWhy / requestRetouche write {type, ref, text, created_at, state} with the note\'s one-line normalization', async () => {
  const p = await open(withApps(APPS));
  try {
    await settle(p);
    await p.page.evaluate(() => CapData.requestWhy(3, '  Leur produit\nsert les\r\n\téquipes terrain.  '));
    await p.page.evaluate(() => CapData.requestRetouche(4, 'Mettre la roadmap\n\nen avant'));
    const reqs = await p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).docs.map((d) => ({ id: d.id, ...d.data() })));
    assert.equal(reqs.length, 2);
    const why = reqs.find((r) => r.type === 'why');
    const ret = reqs.find((r) => r.type === 'retouche');
    assert.match(why.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.keys(why).sort(), ['created_at', 'id', 'ref', 'state', 'text', 'type']);
    assert.deepEqual({ ref: why.ref, text: why.text, state: why.state }, { ref: 3, text: 'Leur produit sert les équipes terrain.', state: 'pending' });
    assert.deepEqual({ ref: ret.ref, text: ret.text, state: ret.state }, { ref: 4, text: 'Mettre la roadmap en avant', state: 'pending' });
    assert.ok(!Number.isNaN(Date.parse(why.created_at)) && !Number.isNaN(Date.parse(ret.created_at)));
    await settle(p);
    assert.deepEqual((await last(p)).pending.map((r) => r.type).sort(), ['retouche', 'why']);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const f of [() => CapData.requestWhy(1, ''), () => CapData.requestWhy(1, ' \n\t '), () => CapData.requestWhy(1, 'x'.repeat(501)),
        () => CapData.requestRetouche(1, 'a\u0007b'), () => CapData.requestRetouche('2', 'ok'), () => CapData.requestRetouche(0, 'ok'), () => CapData.requestWhy(1, 42)]) {
        try { await f(); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(7).fill('error'));
    assert.equal(await p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).size), 2);
  } finally { await p.close(); }
});

test('assemble: a proposals part lands in snapshot.proposals (default []); an unknown part kind is ignored', async () => {
  const docs = gen('g1');
  docs['snapshot/proposals-g1-0'] = { generation: 'g1', items: [{ id: 'p-0a1b2c3d4e5f6071', ref: 1, to_status: 'Applied' }] };
  docs['snapshot/zzz-g1-0'] = { generation: 'other', items: 'not an array' };
  docs['snapshot/meta'].parts.push('snapshot/proposals-g1-0', 'snapshot/zzz-g1-0', 'snapshot/yyy-g1-0'); // yyy is listed but absent
  const p = await open(docs);
  try {
    await settle(p);
    const s = await last(p);
    assert.equal(s.status, 'ok');
    assert.deepEqual(s.snapshot.proposals, [{ id: 'p-0a1b2c3d4e5f6071', ref: 1, to_status: 'Applied' }]);
    assert.equal(s.snapshot.apps.length, 1);
    assert.ok(!('zzz' in s.snapshot) && !('yyy' in s.snapshot));
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await open(gen('g2'));
  try {
    await settle(q);
    assert.deepEqual((await last(q)).snapshot.proposals, []);
  } finally { await q.close(); }
});

test('assemble (Cap): an ecartees_triage part lands in snapshot.ecartees_triage (default []); meta.routine is exposed', async () => {
  const docs = gen('g1');
  const item = { url: 'https://jobs.exemple.test/1', company: 'Exemple', role: null, raison: 'Hors zone', at: '2026-11-26T06:00:00.000Z' };
  docs['snapshot/ecartees_triage-g1-0'] = { generation: 'g1', items: [item] };
  docs['snapshot/meta'].parts.push('snapshot/ecartees_triage-g1-0');
  docs['snapshot/meta'].routine = { at: '2026-11-27T06:12:00.000Z', echecs: [], heure: '07:00' };
  const p = await open(docs);
  try {
    await settle(p);
    const s = await last(p);
    assert.equal(s.status, 'ok');
    assert.deepEqual(s.snapshot.ecartees_triage, [item]);
    assert.deepEqual(s.snapshot.routine, { at: '2026-11-27T06:12:00.000Z', echecs: [], heure: '07:00' });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await open(gen('g2'));
  try {
    await settle(q);
    assert.deepEqual((await last(q)).snapshot.ecartees_triage, []);
  } finally { await q.close(); }
});

test('assemble (Cap): an analyses part lands in snapshot.analyses (default [])', async () => {
  const docs = gen('g1');
  const item = { id: 'a', url: 'https://jobs.exemple.test/1', state: 'en_attente', num: null, raison: null, requested_at: '2026-11-26T06:00:00.000Z' };
  docs['snapshot/analyses-g1-0'] = { generation: 'g1', items: [item] };
  docs['snapshot/meta'].parts.push('snapshot/analyses-g1-0');
  const p = await open(docs);
  try {
    await settle(p);
    assert.deepEqual((await last(p)).snapshot.analyses, [item]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await open(gen('g2'));
  try {
    await settle(q);
    assert.deepEqual((await last(q)).snapshot.analyses, []);
  } finally { await q.close(); }
});

// final wave F6: two requests in the same millisecond never tie on created_at, so the latest one wins
test('created_at is strictly increasing within the page, even in the same millisecond; expectedStatus follows it', async () => {
  const p = await open(withApps(APPS));
  try {
    await settle(p);
    const out = await p.page.evaluate(async () => {
      const RealDate = Date;
      const FIXED = RealDate.parse('2026-11-27T10:00:00.000Z');
      class Frozen extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(FIXED); }
        static now() { return FIXED; }
      }
      globalThis.Date = Frozen;
      try {
        await Promise.all([CapData.requestStatus(3, 'Interview'), CapData.requestStatus(3, 'Offer')]);
        await CapData.requestNote(3, 'même milliseconde');
      } finally { globalThis.Date = RealDate; }
      const reqs = (await (await claude.use('db')).collection('requests').get()).docs.map((d) => d.data());
      return { reqs, expected: CapData.expectedStatus(3) };
    });
    const st = out.reqs.filter((r) => r.type === 'status').sort((a, b) => a.created_at.localeCompare(b.created_at));
    assert.deepEqual(st.map((r) => `${r.from_status}>${r.to_status}`), ['Applied>Interview', 'Interview>Offer']);
    assert.ok(st[1].created_at > st[0].created_at, `${st[0].created_at} < ${st[1].created_at}`);
    const note = out.reqs.find((r) => r.type === 'note');
    assert.ok(note.created_at > st[1].created_at, 'every request kind shares the page clock');
    assert.equal(new Set(out.reqs.map((r) => r.created_at)).size, 3);
    assert.equal(out.expected, 'Offer');
  } finally { await p.close(); }
});

// ---- « Valider pour envoi »: valider / devalider requests ----
test('requestValidate / requestUnvalidate write {type, ref, (prepared_at,) created_at, state} (no text); pendingValidation follows the latest', async () => {
  const p = await open({ ...withApps(APPS),
    'requests/old-v': { type: 'valider', ref: 4, created_at: '2026-11-25T08:00:00Z', state: 'pending' },
    'requests/done-u': { type: 'devalider', ref: 5, created_at: '2026-11-25T09:00:00Z', state: 'applied', applied_at: '2026-11-25T10:00:00Z' },
  });
  try {
    await settle(p);
    const out = await p.page.evaluate(async () => {
      const PREP = '2026-11-26T07:55:00Z';
      const RealDate = Date;
      const FIXED = RealDate.parse('2026-11-27T10:00:00.000Z');
      class Frozen extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(FIXED); }
        static now() { return FIXED; }
      }
      globalThis.Date = Frozen;
      // right after the writes, before the listener delivers: pendingValidation already sees the page's own requests
      let during;
      try {
        await Promise.all([CapData.requestValidate(3, PREP), CapData.requestUnvalidate(3), CapData.requestValidate(3, PREP)]);
        during = CapData.pendingValidation(3);
      } finally { globalThis.Date = RealDate; }
      const reqs = (await (await claude.use('db')).collection('requests').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
      return { reqs, during, v3: CapData.pendingValidation(3), v4: CapData.pendingValidation(4), v5: CapData.pendingValidation(5), v9: CapData.pendingValidation(9) };
    });
    const mine = out.reqs.filter((r) => r.ref === 3).sort((a, b) => a.created_at.localeCompare(b.created_at));
    assert.deepEqual(mine.map((r) => r.type), ['valider', 'devalider', 'valider']);
    for (const r of mine) {
      assert.deepEqual(Object.keys(r).sort(), r.type === 'valider' ? ['created_at', 'id', 'prepared_at', 'ref', 'state', 'type'] : ['created_at', 'id', 'ref', 'state', 'type']);
      assert.equal(r.state, 'pending');
    }
    assert.equal(mine[0].prepared_at, '2026-11-26T07:55:00Z');
    assert.ok(mine[0].created_at < mine[1].created_at && mine[1].created_at < mine[2].created_at, 'strictly increasing created_at');
    assert.deepEqual(out.during, { type: 'valider', at: mine[2].created_at });
    assert.deepEqual(out.v3, { type: 'valider', at: mine[2].created_at });
    assert.deepEqual(out.v4, { type: 'valider', at: '2026-11-25T08:00:00Z' });
    assert.equal(out.v5, null, 'an applied request is no longer pending');
    assert.equal(out.v9, null);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      const P = '2026-11-26T07:55:00Z';
      for (const f of [() => CapData.requestValidate(0, P), () => CapData.requestValidate('3', P), () => CapData.requestValidate(3), () => CapData.requestValidate(3, 'hier'),
        () => CapData.requestUnvalidate(1.5), () => CapData.requestUnvalidate(null)]) {
        try { await f(); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(6).fill('error'));
    await settle(p);
    assert.deepEqual((await last(p)).pending.filter((r) => r.ref === 3).map((r) => r.type), ['valider', 'devalider', 'valider']);
  } finally { await p.close(); }
});

test('pendingOf(ref, type): the latest still-pending request of that type, this page\'s own included; {at, id}', async () => {
  const p = await open({ ...withApps(APPS),
    'requests/n1': { type: 'note', ref: 4, note: 'a', created_at: '2026-11-25T08:00:00Z', state: 'pending' },
    'requests/n2': { type: 'note', ref: 4, note: 'b', created_at: '2026-11-26T08:00:00Z', state: 'pending' },
    'requests/n3': { type: 'note', ref: 4, note: 'c', created_at: '2026-11-27T08:00:00Z', state: 'applied', applied_at: '2026-11-27T09:00:00Z' },
    'requests/r1': { type: 'note', ref: 5, note: 'x', created_at: '2026-11-26T08:00:00Z', state: 'rejected', reason: 'non' },
  });
  try {
    await settle(p);
    const out = await p.page.evaluate(async () => {
      const before = CapData.pendingOf(3, 'note');
      await CapData.requestNote(3, 'une note');
      return { before, own: CapData.pendingOf(3, 'note'), four: CapData.pendingOf(4, 'note'), other: CapData.pendingOf(4, 'why'),
        applied: CapData.pendingOf(5, 'note'), unknown: CapData.pendingOf(99, 'note'), bad: CapData.pendingOf('4', 'note') };
    });
    assert.equal(out.before, null);
    assert.deepEqual(Object.keys(out.own), ['at', 'id']);
    assert.match(out.own.at, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(out.four, { at: '2026-11-26T08:00:00Z', id: out.four.id });
    assert.equal(out.other, null);
    assert.equal(out.applied, null);
    assert.equal(out.unknown, null);
    assert.equal(out.bad, null);
  } finally { await p.close(); }
});

// ---- « J'ai contacté » / « Préparer le dossier » / « J'ai relancé »: contacte / preparer / relance requests (no text) ----
test('requestContacted / requestPrepare / requestRelance refuse a bad ref and write {type, ref, created_at, state: pending}', async () => {
  const p = await open({ ...gen('g1', 3) });
  try {
    await settle(p);
    const out = await p.page.evaluate(async () => {
      const fns = { contacte: CapData.requestContacted, preparer: CapData.requestPrepare, relance: CapData.requestRelance };
      const bad = {};
      for (const [type, f] of Object.entries(fns)) {
        bad[type] = [];
        for (const ref of [0, -1, 1.5, '2', null, undefined, NaN]) {
          try { await f(ref); bad[type].push('ok'); } catch (e) { bad[type].push(e instanceof Error ? 'error' : 'other'); }
        }
      }
      const before = (await (await claude.use('db')).collection('requests').get()).docs.length;
      for (const f of Object.values(fns)) await f(2);
      const reqs = (await (await claude.use('db')).collection('requests').get()).docs.map((d) => d.data());
      return { bad, before, reqs, pend: ['contacte', 'preparer', 'relance'].map((t) => CapData.pendingOf(2, t) && Object.keys(CapData.pendingOf(2, t))) };
    });
    for (const type of ['contacte', 'preparer', 'relance']) assert.deepEqual(out.bad[type], Array(7).fill('error'), type);
    assert.equal(out.before, 0, 'a refused ref writes nothing');
    assert.deepEqual(out.reqs.map((r) => r.type).sort(), ['contacte', 'preparer', 'relance']);
    for (const r of out.reqs) {
      assert.deepEqual(Object.keys(r).sort(), ['created_at', 'ref', 'state', 'type']);
      assert.equal(r.ref, 2);
      assert.equal(r.state, 'pending');
      assert.ok(!Number.isNaN(Date.parse(r.created_at)));
    }
    assert.deepEqual(out.pend, [['at', 'id'], ['at', 'id'], ['at', 'id']]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// « Préparer quand même »: requestPrepare(num, { force: true }) adds force_unconfirmed: true, and nothing else changes
test('requestPrepare(num, { force: true }) writes force_unconfirmed: true; any other opts writes the plain body; same dedupe', async () => {
  const p = await open({ ...gen('g1', 9) });
  try {
    await settle(p);
    const out = await p.page.evaluate(async () => {
      const db = await claude.use('db');
      const a = await CapData.requestPrepare(2, { force: true });
      const again = await CapData.requestPrepare(2, { force: true });
      const plainAfter = await CapData.requestPrepare(2);
      for (const [ref, opts] of [[3, undefined], [4, null], [5, { force: 'true' }], [6, { force: 1 }], [7, { force: false }], [8, 'force'], [9, {}]]) await CapData.requestPrepare(ref, opts);
      const docs = (await db.collection('requests').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
      return { a: a.id, again: again.id, plainAfter: plainAfter.id, docs };
    });
    assert.equal(out.again, out.a, 'a second request of the same row is the same pending request');
    assert.equal(out.plainAfter, out.a, 'the dedupe does not look at the flag');
    const by = Object.fromEntries(out.docs.map((d) => [d.ref, d]));
    assert.equal(out.docs.length, 8);
    assert.deepEqual(Object.keys(by[2]).filter((k) => k !== 'id').sort(), ['created_at', 'force_unconfirmed', 'ref', 'state', 'type']);
    assert.equal(by[2].force_unconfirmed, true);
    for (const ref of [3, 4, 5, 6, 7, 8, 9]) {
      assert.deepEqual(Object.keys(by[ref]).filter((k) => k !== 'id').sort(), ['created_at', 'ref', 'state', 'type'], String(ref));
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no-text requests: a second argument never changes type or ref (contacte and relance take none, preparer only its flag)', async () => {
  const p = await open({ ...gen('g1', 9) });
  try {
    await settle(p);
    const docs = await p.page.evaluate(async () => {
      const hostile = { type: 'status', ref: 99, to_status: 'Applied', from_status: 'Evaluated', state: 'applied', force_unconfirmed: true };
      await CapData.requestContacted(2, hostile);
      await CapData.requestRelance(3, hostile);
      await CapData.requestPrepare(4, { ...hostile, force: true });
      return (await (await claude.use('db')).collection('requests').get()).docs.map((d) => d.data());
    });
    const by = Object.fromEntries(docs.map((d) => [d.type, d]));
    assert.deepEqual(docs.map((d) => [d.type, d.ref, d.state]).sort(), [['contacte', 2, 'pending'], ['preparer', 4, 'pending'], ['relance', 3, 'pending']]);
    assert.deepEqual(Object.keys(by.contacte).sort(), ['created_at', 'ref', 'state', 'type']);
    assert.deepEqual(Object.keys(by.relance).sort(), ['created_at', 'ref', 'state', 'type']);
    assert.deepEqual(Object.keys(by.preparer).sort(), ['created_at', 'force_unconfirmed', 'ref', 'state', 'type']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- Task 10: the last visit (settings/visite) and the sort requests (remettre, ecarter, remettre_url) ----
const reqBodies = (p) => p.page.evaluate(async () => (await (await claude.use('db')).collection('requests').get()).docs.map((d) => d.data()));

test('saveVisit writes settings/visite {at}; the state carries visit and visit_loaded; a bad date is refused', async () => {
  const p = await open({ ...gen('g1') });
  try {
    await settle(p);
    let s = await last(p);
    assert.equal(s.visit, null);
    assert.equal(s.visit_loaded, true);
    await p.page.evaluate(() => CapData.saveVisit('2026-12-04T07:30:00.000Z'));
    await settle(p);
    assert.deepEqual(await p.page.evaluate(() => window.__fake.db.docs['settings/visite']), { at: '2026-12-04T07:30:00.000Z' });
    s = await last(p);
    assert.deepEqual(s.visit, { at: '2026-12-04T07:30:00.000Z' });
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const v of ['', 'hier', null, 12, '2026-13-45T00:00:00Z']) {
        try { await CapData.saveVisit(v); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(5).fill('error'));
    assert.deepEqual(await p.page.evaluate(() => window.__fake.db.docs['settings/visite']), { at: '2026-12-04T07:30:00.000Z' });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a stored visit is read; a malformed one reads as no visit
  const q = await open({ ...gen('g1'), 'settings/visite': { at: '2026-12-03T18:05:00.000Z' } });
  try {
    await settle(q);
    assert.deepEqual((await last(q)).visit, { at: '2026-12-03T18:05:00.000Z' });
  } finally { await q.close(); }
  const r = await open({ ...gen('g1'), 'settings/visite': { at: '<img src=x>' } });
  try {
    await settle(r);
    const s = await last(r);
    assert.equal(s.visit, null);
    assert.equal(s.visit_loaded, true);
  } finally { await r.close(); }
});

test('visit_previous is the visit stored before this page session; saveVisit leaves it as it was', async () => {
  const p = await open({ ...gen('g1'), 'settings/visite': { at: '2026-12-03T18:05:00.000Z' } });
  try {
    await settle(p);
    let s = await last(p);
    assert.deepEqual([s.visit_previous, s.visit_previous_loaded], [{ at: '2026-12-03T18:05:00.000Z' }, true]);
    await p.page.evaluate(() => CapData.saveVisit('2026-12-04T07:30:00.000Z'));
    await settle(p);
    s = await last(p);
    assert.deepEqual(s.visit, { at: '2026-12-04T07:30:00.000Z' });
    assert.deepEqual(s.visit_previous, { at: '2026-12-03T18:05:00.000Z' });
    // a write from elsewhere (another tab) changes visit, never visit_previous
    await p.page.evaluate(async () => { await (await claude.use('db')).doc('settings/visite').set({ at: '2026-12-04T08:00:00.000Z' }); });
    await settle(p);
    s = await last(p);
    assert.deepEqual([s.visit, s.visit_previous], [{ at: '2026-12-04T08:00:00.000Z' }, { at: '2026-12-03T18:05:00.000Z' }]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no stored visit: null, known
  const q = await open({ ...gen('g1') });
  try {
    await settle(q);
    const s = await last(q);
    assert.deepEqual([s.visit_previous, s.visit_previous_loaded], [null, true]);
  } finally { await q.close(); }
  // before the visit listener delivers: not known
  const r = await openPage(browser, { url: server.url, manualStart: true, fake: { db: { docs: { ...gen('g1') }, latencyMs: 400 } } });
  try {
    const s = await r.page.evaluate(() => { CapData.start(() => {}); return CapData.getState(); });
    assert.deepEqual([s.visit_previous, s.visit_previous_loaded], [null, false]);
  } finally { await r.close(); }
});

test('requestRemettre / requestEcarter: two close calls give one request; the other verdict is a new one; bad refs refused', async () => {
  const p = await open({ ...gen('g1', 3) });
  try {
    await settle(p);
    await p.page.evaluate(() => Promise.all([CapData.requestRemettre(12), CapData.requestRemettre(12)]));
    await settle(p);
    let reqs = await reqBodies(p);
    assert.equal(reqs.length, 1);
    assert.deepEqual(Object.keys(reqs[0]).sort(), ['created_at', 'ref', 'state', 'type']);
    assert.deepEqual({ type: reqs[0].type, ref: reqs[0].ref, state: reqs[0].state }, { type: 'remettre', ref: 12, state: 'pending' });
    assert.ok(!Number.isNaN(Date.parse(reqs[0].created_at)));
    // still pending: asking again writes nothing; écarter (the other verdict) is a new request, then remettre again
    await p.page.evaluate(() => CapData.requestRemettre(12));
    await p.page.evaluate(() => Promise.all([CapData.requestEcarter(12), CapData.requestEcarter(12)]));
    await settle(p);
    reqs = await reqBodies(p);
    assert.deepEqual(reqs.map((r) => r.type).sort(), ['ecarter', 'remettre']);
    await p.page.evaluate(() => CapData.requestRemettre(12));
    await settle(p);
    assert.equal((await reqBodies(p)).length, 3);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const ref of [0, -1, 1.5, '2', null]) {
        for (const f of [CapData.requestRemettre, CapData.requestEcarter]) {
          try { await f(ref); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
        }
      }
      return out;
    });
    assert.deepEqual(bad, Array(10).fill('error'));
    assert.equal((await reqBodies(p)).length, 3);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('requestRemettreUrl sends {type: remettre_url, url, created_at, state}; one in flight per URL; bad URLs refused', async () => {
  const p = await open({ ...gen('g1') });
  try {
    await settle(p);
    const url = 'https://jobs.exemple.test/offre/12';
    await p.page.evaluate((u) => Promise.all([CapData.requestRemettreUrl(u), CapData.requestRemettreUrl(u)]), url);
    await settle(p);
    const reqs = await reqBodies(p);
    assert.equal(reqs.length, 1);
    assert.deepEqual(Object.keys(reqs[0]).sort(), ['created_at', 'state', 'type', 'url']);
    assert.deepEqual({ type: reqs[0].type, url: reqs[0].url, state: reqs[0].state }, { type: 'remettre_url', url, state: 'pending' });
    await p.page.evaluate(() => CapData.requestRemettreUrl('https://jobs.exemple.test/offre/13'));
    await settle(p);
    assert.equal((await reqBodies(p)).length, 2);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const u of ['javascript:alert(1)', 'http://jobs.exemple.test/1', 'https://a.test/x y', 'https://a.test/x|y', `https://a.test/${'x'.repeat(500)}`, '', null, 'https://a.test/\u0007']) {
        try { await CapData.requestRemettreUrl(u); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(8).fill('error'));
    assert.equal((await reqBodies(p)).length, 2);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('requestDepanner and requestAnnulerCorrection write and dedupe', async () => {
  const p = await open({ ...gen('g1') });
  try {
    await settle(p);
    await p.page.evaluate(() => Promise.all([CapData.requestDepanner('routine_echec'), CapData.requestDepanner('routine_echec')]));
    await settle(p);
    let reqs = await reqBodies(p);
    assert.equal(reqs.length, 1);
    assert.deepEqual(Object.keys(reqs[0]).sort(), ['created_at', 'souci', 'state', 'type']);
    assert.deepEqual({ type: reqs[0].type, souci: reqs[0].souci, state: reqs[0].state }, { type: 'depanner', souci: 'routine_echec', state: 'pending' });
    await p.page.evaluate(() => CapData.requestDepanner('routine_absente'));
    await settle(p);
    assert.equal((await reqBodies(p)).length, 2);
    const r1 = await p.page.evaluate(() => Promise.all([CapData.requestAnnulerCorrection('c-code-00000001'), CapData.requestAnnulerCorrection('c-code-00000001')]));
    assert.ok(r1[0].id && r1[0].id === r1[1].id);
    await settle(p);
    reqs = await reqBodies(p);
    assert.equal(reqs.length, 3);
    const a = reqs.find((b) => b.type === 'annuler_correction');
    assert.deepEqual(Object.keys(a).sort(), ['created_at', 'id', 'state', 'type']);
    assert.deepEqual([a.id, a.state], ['c-code-00000001', 'pending']);
    await p.page.evaluate(() => CapData.requestAnnulerCorrection('c-code-00000002'));
    await settle(p);
    assert.equal((await reqBodies(p)).length, 4);
    const bad = await p.page.evaluate(async () => {
      const out = [];
      for (const fn of [() => CapData.requestDepanner('outlook'), () => CapData.requestDepanner(''), () => CapData.requestDepanner(null), () => CapData.requestDepanner(['routine_echec']),
        () => CapData.requestAnnulerCorrection('pas un id'), () => CapData.requestAnnulerCorrection('c-court'), () => CapData.requestAnnulerCorrection(`c-${'a'.repeat(33)}`), () => CapData.requestAnnulerCorrection('c-ABCDEFGHIJ'), () => CapData.requestAnnulerCorrection(null)]) {
        try { await fn(); out.push('ok'); } catch (e) { out.push(e instanceof Error ? 'error' : 'other'); }
      }
      return out;
    });
    assert.deepEqual(bad, Array(9).fill('error'));
    assert.equal((await reqBodies(p)).length, 4);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});
