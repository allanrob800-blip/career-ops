import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const SCREENS = ['accueil', 'offres', 'suivi'];

for (const [label, device] of [['iphone', 'iPhone 15 Pro Max'], ['desktop', { width: 1440, height: 900 }], ['narrow', { width: 360, height: 740 }], ['tablet', { width: 720, height: 900 }]]) {
  test(`smoke ${label}: title, nav visible, no horizontal scroll, no errors`, async () => {
    const p = await openPage(browser, { url: server.url, device });
    try {
      assert.equal(await p.page.title(), 'Cap');
      if (label === 'iphone' || label === 'desktop') assert.ok(await p.page.locator('#nav').isVisible());
      const { sw, cw } = await p.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      assert.ok(sw <= cw, `scrollWidth ${sw} > clientWidth ${cw}`);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('routing: hash selects a tab, aria-current set (#suivi shows Accueil while nothing is sent)', async () => {
  const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 } });
  try {
    for (const name of SCREENS.filter((n) => n !== 'suivi')) {
      await p.page.evaluate((n) => { location.hash = n; }, name);
      await p.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, name);
      const visible = await p.page.evaluate(() => [...document.querySelectorAll('[data-screen]')].filter((e) => !e.hidden).map((e) => e.dataset.screen));
      assert.deepEqual(visible, [name]);
      assert.equal(await p.page.locator('#nav [aria-current="page"]').getAttribute('href'), `#${name}`);
    }
    assert.deepEqual(await p.page.evaluate(() => CapApp.ROUTES), SCREENS);
    // an empty base has sent nothing: the Suivi tab is hidden, and #suivi shows Accueil at #accueil
    assert.deepEqual((await p.page.locator('#nav .nav-item:visible').allInnerTexts()).map((s) => s.trim()), ['Accueil', 'Offres']);
    await p.page.evaluate(() => { location.hash = 'suivi'; });
    await p.page.waitForFunction(() => location.hash === '#accueil' && !document.getElementById('screen-accueil').hidden);
    assert.equal(await p.page.locator('#nav [aria-current="page"]').getAttribute('href'), '#accueil');
    assert.equal(await p.page.evaluate(() => document.getElementById('screen-suivi').hidden), true);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('legacy hashes: #candidatures leads to offres, #messages to suivi (Accueil while nothing is sent); #planning, #analytique, #reglages and unknown ones to accueil; no error', async () => {
  const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 } });
  try {
    // an empty base has sent nothing: #messages, like #suivi, shows Accueil
    for (const [hash, want] of [['candidatures', 'offres'], ['messages', 'accueil'], ['planning', 'accueil'], ['analytique', 'accueil'], ['reglages', 'accueil'], ['nimportequoi', 'accueil']]) {
      const from = want === 'offres' ? 'accueil' : 'offres';
      await p.page.evaluate((h) => { location.hash = h; }, from);
      await p.page.waitForFunction((f) => !document.getElementById(`screen-${f}`).hidden, from);
      await p.page.evaluate((h) => { location.hash = h; }, hash);
      await p.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, want);
      const visible = await p.page.evaluate(() => [...document.querySelectorAll('[data-screen]')].filter((e) => !e.hidden).map((e) => e.dataset.screen));
      assert.deepEqual(visible, [want], `#${hash}`);
      assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), want);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a page opened straight on an old link
  for (const [hash, want] of [['candidatures', 'offres'], ['messages', 'accueil'], ['reglages', 'accueil']]) {
    const q = await openPage(browser, { url: server.url, hash, device: { width: 1440, height: 900 } });
    try {
      await q.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, want);
      assert.deepEqual(q.errors, []);
    } finally { await q.close(); }
  }
});

test('mobile: tab bar shows its tabs (Suivi hidden while nothing is sent) and no « Plus » button, touch targets >= 44px', async () => {
  const p = await openPage(browser, { url: server.url, device: 'iPhone 15 Pro Max' });
  try {
    const labels = await p.page.locator('#nav a:visible, #nav button:visible').allInnerTexts();
    assert.deepEqual(labels.map((s) => s.trim()), ['Accueil', 'Offres']);
    assert.equal(await p.page.locator('#more-btn, #more-sheet').count(), 0);
    for (const b of await p.page.locator('#nav a:visible, #nav button:visible').all()) {
      const box = await b.boundingBox();
      assert.ok(box.height >= 44 && box.width >= 44, 'touch target >= 44px');
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a stored accent « bleu » and reduced motion are still applied at load, with no settings screen', async () => {
  const p = await openPage(browser, { url: server.url, device: { width: 1440, height: 900 }, fake: { db: { docs: { 'settings/prefs': { accent: 'bleu', reduced_motion: true } } }, mcp: { mode: 'null' } } });
  try {
    await p.page.waitForFunction(() => document.documentElement.dataset.accent === 'bleu');
    assert.equal(await p.page.evaluate(() => document.documentElement.dataset.motion), 'reduce');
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
