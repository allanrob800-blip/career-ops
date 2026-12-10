import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const SCREENS = ['aujourdhui', 'offres', 'candidatures', 'documents'];
const LABELS = ['Aujourd\'hui', 'Offres', 'Candidatures', 'Documents'];

for (const [label, device] of [['iphone', 'iPhone 15 Pro Max'], ['desktop', { width: 1440, height: 900 }], ['narrow', { width: 360, height: 740 }], ['tablet', { width: 720, height: 900 }]]) {
  test(`smoke ${label}: title, nav visible, no horizontal scroll, no errors`, async () => {
    const p = await openPage(browser, { url: server.url, device });
    try {
      assert.equal(await p.page.title(), 'Cap');
      assert.ok(await p.page.locator('#nav').isVisible());
      const { sw, cw } = await p.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.ok(sw <= cw, `scrollWidth ${sw} > clientWidth ${cw}`);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('routing: hash selects a tab, aria-current set; the four tabs are always shown', async () => {
  const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 } });
  try {
    for (const name of SCREENS) {
      await p.page.evaluate((n) => { location.hash = n; }, name);
      await p.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, name);
      const visible = await p.page.evaluate(() => [...document.querySelectorAll('[data-screen]')].filter((e) => !e.hidden).map((e) => e.dataset.screen));
      assert.deepEqual(visible, [name]);
      assert.equal(await p.page.locator('#nav [aria-current="page"]').getAttribute('href'), `#${name}`);
    }
    assert.deepEqual(await p.page.evaluate(() => CapApp.ROUTES), SCREENS);
    assert.deepEqual((await p.page.locator('#nav .nav-item:visible').allInnerTexts()).map((s) => s.trim()), LABELS);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('legacy hashes: #accueil leads to aujourdhui, #suivi and #messages to candidatures; #planning, #analytique, #reglages and unknown ones to aujourdhui; no error', async () => {
  const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 } });
  try {
    for (const [hash, want] of [['accueil', 'aujourdhui'], ['suivi', 'candidatures'], ['messages', 'candidatures'], ['candidatures', 'candidatures'], ['planning', 'aujourdhui'], ['analytique', 'aujourdhui'], ['reglages', 'aujourdhui'], ['nimportequoi', 'aujourdhui']]) {
      const from = want === 'offres' ? 'documents' : 'offres';
      await p.page.evaluate((h) => { location.hash = h; }, from);
      await p.page.waitForFunction((f) => !document.getElementById(`screen-${f}`).hidden, from);
      await p.page.evaluate((h) => { location.hash = h; }, hash);
      await p.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, want);
      const visible = await p.page.evaluate(() => [...document.querySelectorAll('[data-screen]')].filter((e) => !e.hidden).map((e) => e.dataset.screen));
      assert.deepEqual(visible, [want], `#${hash}`);
      assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), want);
      assert.equal(await p.page.evaluate(() => location.hash), `#${want}`, `#${hash} rewritten`);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a page opened straight on an old link
  for (const [hash, want] of [['accueil', 'aujourdhui'], ['suivi', 'candidatures'], ['messages', 'candidatures'], ['reglages', 'aujourdhui']]) {
    const q = await openPage(browser, { url: server.url, hash, device: { width: 1440, height: 900 } });
    try {
      await q.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, want);
      assert.equal(await q.page.evaluate(() => location.hash), `#${want}`);
      assert.deepEqual(q.errors, []);
    } finally { await q.close(); }
  }
});

test('mobile: tab bar shows its four tabs and no « Plus » button, touch targets >= 44px', async () => {
  const p = await openPage(browser, { url: server.url, device: 'iPhone 15 Pro Max' });
  try {
    const labels = await p.page.locator('#nav a:visible, #nav button:visible').allInnerTexts();
    assert.deepEqual(labels.map((s) => s.trim()), LABELS);
    assert.equal(await p.page.locator('#more-btn, #more-sheet').count(), 0);
    for (const b of await p.page.locator('#nav a:visible, #nav button:visible').all()) {
      const box = await b.boundingBox();
      assert.ok(box.height >= 44 && box.width >= 44, 'touch target >= 44px');
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a stored « réduire les animations » is applied at load, with no settings screen and one accent', async () => {
  const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 }, fake: { db: { docs: { 'settings/prefs': { accent: 'corail', reduced_motion: true } } }, mcp: { mode: 'null' } } });
  try {
    await p.page.waitForFunction(() => document.documentElement.dataset.motion === 'reduce');
    assert.equal(await p.page.evaluate(() => document.documentElement.dataset.accent), undefined, 'a stored accent no longer changes the page');
    assert.equal(await p.page.locator('#screen-reglages').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('themes and reduced motion load without errors; dark theme darkens background', async () => {
  const bg = {};
  for (const theme of ['light', 'dark']) {
    const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 }, theme, reducedMotion: true });
    try {
      bg[theme] = await p.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
  assert.notEqual(bg.light, bg.dark);
});

test('fake claude: use() resolves namespaces, null for mcp null mode and unknown', async () => {
  const p = await openPage(browser, { url: server.url, fake: { db: { docs: { 'snapshot/meta': { v: 1 } } }, mcp: { mode: 'null' } } });
  try {
    const r = await p.page.evaluate(async () => {
      const db = await window.claude.use('db');
      const metaSnap = await db.doc('snapshot/meta').get();
      const meta = { exists: metaSnap.exists, data: metaSnap.data() };
      const events = [];
      const unsub = db.doc('snapshot/meta').onSnapshot((s) => events.push(s.data().v));
      await new Promise((r) => setTimeout(r, 20));
      await db.doc('snapshot/meta').update({ v: 2 });
      unsub();
      return { meta, events, mcp: await window.claude.use('mcp'), nope: await window.claude.use('zzz'), uid: await (await window.claude.use('user')).id(), calls: window.__calls.length };
    });
    assert.equal(r.meta.exists, true);
    assert.deepEqual(r.meta.data, { v: 1 });
    assert.deepEqual(r.events, [1, 2]);
    assert.equal(r.mcp, null);
    assert.equal(r.nope, null);
    assert.equal(r.uid, 'u1');
    assert.ok(r.calls > 0);
  } finally { await p.close(); }
});
