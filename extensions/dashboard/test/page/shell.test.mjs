// The page shell (Task 6 of the refonte): four tabs, the old links, the floating tab bar on a phone and the side
// column on a computer, the native style (Figtree, grey ground, white groups, large titles), the shared row helpers
// of CapUI, and nothing personal in the DOM.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, NOW } from './fixtures.mjs';

const ROUTES = ['aujourdhui', 'offres', 'candidatures', 'documents'];
const LABELS = ['Aujourd\'hui', 'Offres', 'Candidatures', 'Documents'];
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

let server, browser, DOCS;
before(async () => { DOCS = fixtureDocs(); server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

async function open(opts = {}) {
  const { docs = DOCS, ...rest } = opts;
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, fake: { db: { docs: structuredClone(docs) }, mcp: { mode: 'null' } }, ...rest });
  p.page.setDefaultTimeout(5000);
  return p;
}
const shown = (p) => p.page.evaluate(() => [...document.querySelectorAll('[data-screen]')].filter((e) => !e.hidden).map((e) => e.dataset.screen));
const waitScreen = (p, name) => p.page.waitForFunction((n) => { const s = document.getElementById(`screen-${n}`); return s && !s.hidden && s.querySelector('.screen-body').dataset.view; }, name);

// WCAG relative-luminance contrast of two #rrggbb / rgb() colours.
function lum(c) {
  const m = c.startsWith('#') ? c.slice(1).match(/../g).map((h) => parseInt(h, 16)) : c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
  const [r, g, b] = m.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test('four tabs and legacy hashes', async () => {
  const p = await open({ device: DESKTOP });
  try {
    assert.deepEqual(await p.page.evaluate(() => CapApp.ROUTES), ROUTES);
    assert.deepEqual((await p.page.locator('#nav .nav-item').allInnerTexts()).map((s) => s.trim()), LABELS);
    assert.deepEqual(await p.page.locator('#nav .nav-item').evaluateAll((l) => l.map((a) => a.getAttribute('href'))), ROUTES.map((r) => `#${r}`));
    for (const r of ROUTES) {
      await p.page.evaluate((h) => { location.hash = h; }, r);
      await waitScreen(p, r);
      assert.deepEqual(await shown(p), [r]);
      assert.equal(await p.page.locator('#nav [aria-current="page"]').getAttribute('href'), `#${r}`);
      assert.equal(await p.page.locator(`#screen-${r} h1`).innerText(), LABELS[ROUTES.indexOf(r)]);
    }
    // old links: the address is rewritten in place (no extra history entry), the right tab is shown
    for (const [hash, want] of [['accueil', 'aujourdhui'], ['suivi', 'candidatures'], ['messages', 'candidatures'], ['nimportequoi', 'aujourdhui']]) {
      await p.page.evaluate(() => { location.hash = 'documents'; });
      await waitScreen(p, 'documents');
      const before = await p.page.evaluate(() => history.length);
      await p.page.evaluate((h) => { location.hash = h; }, hash);
      await p.page.waitForFunction((w) => location.hash === `#${w}`, want);
      await waitScreen(p, want);
      assert.deepEqual(await shown(p), [want], `#${hash}`);
      assert.equal(await p.page.evaluate(() => history.length), before + 1, `#${hash}: one entry, rewritten`);
      assert.equal(await p.page.locator('#nav [aria-current="page"]').getAttribute('href'), `#${want}`);
    }
    // the morning screen, the search button and the Ctrl/Cmd-K palette are gone
    assert.equal(await p.page.locator('#matin, #search-btn, #nav-search').count(), 0);
    await p.page.keyboard.press('Control+K');
    await p.page.waitForTimeout(50);
    assert.equal(await p.page.locator('#palette').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a page opened on an old link
  const q = await open({ device: DESKTOP, hash: 'accueil', init: () => { window.__hc = 0; addEventListener('hashchange', () => { window.__hc++; }); } });
  try {
    await q.page.waitForFunction(() => location.hash === '#aujourdhui');
    await waitScreen(q, 'aujourdhui');
    assert.equal(await q.page.evaluate(() => window.__hc), 0, 'rewritten in place: no hashchange');
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('tab bar at 390px, sidebar at 1280px', async () => {
  const p = await open({ device: PHONE });
  try {
    await waitScreen(p, 'aujourdhui');
    const nav = await p.page.locator('#nav').evaluate((n) => {
      const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
      return { left: r.left, right: r.right, bottom: r.bottom, height: r.height, radius: cs.borderTopLeftRadius, position: cs.position };
    });
    assert.deepEqual(nav, { left: 14, right: 390 - 14, bottom: 844 - 14, height: 62, radius: '31px', position: 'fixed' });
    for (const box of await p.page.locator('#nav .nav-item').evaluateAll((l) => l.map((a) => a.getBoundingClientRect().toJSON()))) {
      assert.ok(box.width >= 44 && box.height >= 44, `tab ${box.width}x${box.height}`);
    }
    assert.equal(await p.page.locator('#nav .brand').isVisible(), false);
    const h1 = await p.page.locator('#h-aujourdhui').evaluate((h) => { const cs = getComputedStyle(h); return [cs.fontSize, cs.fontWeight]; });
    assert.deepEqual(h1, ['34px', '800']);
    // the last content is never under the bar
    const pad = await p.page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom));
    assert.ok(pad >= 62 + 14, `body padding-bottom ${pad}`);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  const q = await open({ device: DESKTOP });
  try {
    await waitScreen(q, 'aujourdhui');
    const nav = await q.page.locator('#nav').evaluate((n) => { const r = n.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; });
    assert.deepEqual(nav, { left: 0, top: 0, width: 248, height: 800 });
    const main = await q.page.locator('#main').boundingBox();
    assert.ok(main.x >= 248, `main starts at ${main.x}`);
    assert.ok(await q.page.locator('#nav .brand').isVisible());
    for (const box of await q.page.locator('#nav .nav-item').evaluateAll((l) => l.map((a) => a.getBoundingClientRect().toJSON()))) {
      assert.ok(box.height >= 44, `side item ${box.height}`);
    }
    const h1 = await q.page.locator('#h-aujourdhui').evaluate((h) => { const cs = getComputedStyle(h); return [cs.fontSize, cs.fontWeight]; });
    assert.deepEqual(h1, ['34px', '800']);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('native style: Figtree with its fallback, grey ground, white groups at 14px, one accent', async () => {
  const p = await open({ device: PHONE });
  try {
    await waitScreen(p, 'aujourdhui');
    const href = await p.page.locator('link[rel=stylesheet][href*="fonts.googleapis.com/css2"]').getAttribute('href');
    assert.match(href, /family=Figtree/);
    const st = await p.page.evaluate(() => {
      const host = document.createElement('div');
      host.innerHTML = CapUI.groupHtml('Groupe', CapUI.rowHtml({ logo: 'Acme', title: 'Poste', sub: 'Acme, Ville', attrs: { 'data-open': 1 } }));
      document.querySelector('#main').append(host);
      const g = host.querySelector('.group-list');
      const out = { font: getComputedStyle(document.body).fontFamily, bg: getComputedStyle(document.body).backgroundColor,
        group: getComputedStyle(g).backgroundColor, radius: getComputedStyle(g).borderTopLeftRadius,
        acc: getComputedStyle(document.documentElement).getPropertyValue('--acc').trim() };
      host.remove();
      return out;
    });
    assert.match(st.font, /^Figtree, system-ui, -apple-system, sans-serif$/);
    assert.equal(st.bg, 'rgb(242, 242, 247)');
    assert.equal(st.group, 'rgb(255, 255, 255)');
    assert.equal(st.radius, '14px');
    assert.equal(st.acc.toUpperCase(), '#0A66FF');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('long names ellipsize at 390px', async () => {
  const p = await open({ device: PHONE });
  try {
    await waitScreen(p, 'aujourdhui');
    const LONG = 'Responsable du développement commercial grands comptes et partenariats internationaux';
    const CO = 'Société Coopérative Exemple des Transports et de la Logistique du Grand Ouest Atlantique';
    assert.ok(LONG.length >= 80 && CO.length >= 80);
    const r = await p.page.evaluate(([title, co]) => {
      const host = document.createElement('div');
      host.id = 'probe';
      host.innerHTML = CapUI.groupHtml('Toutes', CapUI.rowHtml({ logo: co, title, sub: `${co}, Ville-Exemple`, pill: CapUI.pillHtml('4,2', 'good'), attrs: { 'data-open': 1 } })
        + CapUI.rowHtml({ logo: co, title, sub: co, href: '#offres' }));
      document.querySelector('#screen-aujourdhui .screen-body').after(host);
      return [...host.querySelectorAll('.row')].map((row) => {
        const t = row.querySelector('.row-title'), s = row.querySelector('.row-sub'), pill = row.querySelector('.pill');
        return { row: [row.scrollWidth, row.clientWidth], rowRight: row.getBoundingClientRect().right,
          title: [t.scrollWidth > t.clientWidth, getComputedStyle(t).textOverflow, getComputedStyle(t).whiteSpace, t.getBoundingClientRect().height],
          sub: [getComputedStyle(s).textOverflow, getComputedStyle(s).whiteSpace],
          pillRight: pill ? pill.getBoundingClientRect().right : null, text: row.textContent };
      });
    }, [LONG, CO]);
    for (const x of r) {
      assert.ok(x.row[0] <= x.row[1], `row scrollWidth ${x.row[0]} > clientWidth ${x.row[1]}`);
      assert.ok(x.rowRight <= 390, `row right ${x.rowRight}`);
      assert.deepEqual(x.title.slice(0, 3), [true, 'ellipsis', 'nowrap'], 'the title is cut with an ellipsis, on one line');
      assert.ok(x.title[3] < 30, `one line title, ${x.title[3]}px`);
      assert.deepEqual(x.sub, ['ellipsis', 'nowrap']);
      assert.ok(x.text.includes(LONG), 'the whole title stays in the DOM');
      if (x.pillRight != null) assert.ok(x.pillRight <= 390 - 16, `pill visible, right ${x.pillRight}`);
    }
    const sw = await p.page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= 390, `page scrollWidth ${sw}`);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no candidate name, email or phone in the DOM', async () => {
  const kit = Object.fromEntries(DOCS['snapshot/meta'].kit.map((k) => [k.key, k.value]));
  const secrets = [kit.first_name, kit.email, kit.phone, kit.phone_intl, kit.linkedin, 'linkedin.com/in/camille-test'];
  assert.ok(secrets.every((s) => typeof s === 'string' && s.length > 3), 'the fixture carries them');
  for (const device of [PHONE, DESKTOP]) {
    const p = await open({ device });
    try {
      for (const r of ROUTES) {
        await p.page.evaluate((h) => { location.hash = h; }, r);
        await p.page.waitForFunction((n) => { const b = document.querySelector(`#screen-${n} .screen-body`); return b && b.dataset.view && !b.dataset.view.startsWith('gate-loading'); }, r);
        const text = await p.page.evaluate(() => document.body.innerText);
        for (const s of secrets) assert.ok(!text.includes(s), `${r} at ${device.width}px shows « ${s} »`);
      }
      assert.equal(await p.page.evaluate(() => document.title), 'Cap');
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('logo colour is stable and passes 4.5:1', async () => {
  const names = ['Acme', 'Acme Corp', 'Société Générale Exemple', 'HelloExemple', 'delta', 'X', '?', '', '  ', '3M Exemple', 'Ωmega Lab', '<img src=x>'];
  for (let i = 0; i < 300; i++) names.push(`Entreprise ${i}`);
  const run = () => openPage(browser, { url: server.url, device: PHONE, fake: { db: { docs: {} } } });
  const a = await run(), b = await run();
  try {
    const [x, y] = await Promise.all([a, b].map((p) => p.page.evaluate((list) => list.map((n) => CapUI.logo(n)), names)));
    assert.deepEqual(x, y, 'the same name gives the same tile on every load');
    assert.deepEqual(await a.page.evaluate(() => [CapUI.logo('Acme'), CapUI.logo('  acme '), CapUI.logo('ACME')].map((l) => l.bg)), Array(3).fill(x[0].bg), 'case and spaces do not change the colour');
    const bgs = new Set(x.map((l) => l.bg.toUpperCase()));
    assert.equal(bgs.size, 10, `ten colours used, got ${[...bgs]}`);
    for (const bg of bgs) {
      assert.match(bg, /^#[0-9A-F]{6}$/);
      assert.ok(contrast(bg, '#FFFFFF') >= 4.5, `${bg} against white: ${contrast(bg, '#FFFFFF').toFixed(2)}`);
    }
    const by = Object.fromEntries(names.slice(0, 12).map((n, i) => [n, x[i].initials]));
    assert.equal(by.Acme, 'AC');
    assert.equal(by['Acme Corp'], 'AC');
    assert.equal(by['Société Générale Exemple'], 'SG');
    assert.equal(by.HelloExemple, 'HE');
    assert.equal(by.delta, 'DE');
    assert.equal(by['Ωmega Lab'], 'ΩL');
    assert.equal(by['<img src=x>'], 'IS');
    for (const n of ['X', '?', '', '  ']) assert.ok(by[n].length >= 1 && by[n].length <= 2, `« ${n} » → « ${by[n]} »`);
    for (const l of x) assert.ok([...l.initials].length <= 2 && l.initials === l.initials.toUpperCase(), l.initials);
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); await b.close(); }
});

test('row, group, pill, segments and chips: text escaped, state marked, empty group absent', async () => {
  const p = await open({ device: PHONE });
  try {
    await waitScreen(p, 'aujourdhui');
    const r = await p.page.evaluate(() => {
      const H = '<img src=x onerror=alert(1)>';
      const row = CapUI.rowHtml({ logo: H, title: H, sub: H, pill: CapUI.pillHtml(H, 'warn'), attrs: { 'data-open': '7', 'aria-label': H, 'onclick': 'x()', 'bad name': 'y' } });
      const link = CapUI.rowHtml({ logo: { initials: 'ZZ', bg: '#123456' }, title: 'Lien', href: 'javascript:alert(1)' });
      const ext = CapUI.rowHtml({ title: 'Annonce', href: 'https://exemple.test/offre' });
      const host = document.createElement('div');
      host.innerHTML = CapUI.groupHtml(H, row + link + ext)
        + CapUI.segHtml('vue', [{ id: 'a', label: 'À décider', count: 3 }, { id: 'b', label: H, count: 0 }], 'a', 'Vue')
        + CapUI.chipsHtml('tri', [{ id: 'note', label: 'Meilleure note' }, { id: 'date', label: 'Plus récentes' }], 'date', 'Trier');
      document.body.append(host);
      const out = {
        imgs: host.querySelectorAll('img').length,
        title: host.querySelector('.group-title').textContent,
        rowTag: host.querySelector('[data-open]').tagName, rowType: host.querySelector('[data-open]').type,
        onclick: host.querySelector('[onclick]') !== null, label: host.querySelector('[data-open]').getAttribute('aria-label'),
        pill: [host.querySelector('.pill').className, host.querySelector('.pill').textContent],
        tiles: [...host.querySelectorAll('.logo')].map((l) => [l.textContent, l.getAttribute('aria-hidden')]),
        jsHref: [...host.querySelectorAll('a')].map((a) => a.getAttribute('href')),
        extTarget: host.querySelector('a[href^="https"]')?.getAttribute('rel'),
        seg: [...host.querySelectorAll('.seg button')].map((b) => [b.dataset.seg, b.dataset.id, b.getAttribute('aria-pressed'), b.textContent.replace(/\s+/g, ' ').trim()]),
        segLabel: host.querySelector('.seg').getAttribute('aria-label'),
        chips: [...host.querySelectorAll('.chips button')].map((b) => [b.dataset.chips, b.dataset.id, b.getAttribute('aria-pressed')]),
        empty: CapUI.groupHtml('Rien', ''),
        tones: ['good', 'warn', 'neutral', 'acc', 'zzz'].map((t) => CapUI.pillHtml('x', t).match(/pill-(\w+)/)[1]),
      };
      host.remove();
      return out;
    });
    assert.equal(r.imgs, 0);
    assert.equal(r.title, '<img src=x onerror=alert(1)>');
    assert.deepEqual([r.rowTag, r.rowType], ['BUTTON', 'button']);
    assert.equal(r.onclick, false, 'only data-, aria- and a few safe attributes');
    assert.equal(r.label, '<img src=x onerror=alert(1)>');
    assert.deepEqual(r.pill, ['pill pill-warn', '<img src=x onerror=alert(1)>']);
    assert.deepEqual(r.tiles, [['IS', 'true'], ['ZZ', 'true']]);
    assert.deepEqual(r.jsHref, ['https://exemple.test/offre'], 'a javascript: link is never a link');
    assert.equal(r.extTarget, 'noopener noreferrer');
    assert.deepEqual(r.seg, [['vue', 'a', 'true', 'À décider 3'], ['vue', 'b', 'false', '<img src=x onerror=alert(1)> 0']]);
    assert.equal(r.segLabel, 'Vue');
    assert.deepEqual(r.chips, [['tri', 'note', 'false'], ['tri', 'date', 'true']]);
    assert.equal(r.empty, '');
    assert.deepEqual(r.tones, ['good', 'warn', 'neutral', 'acc', 'neutral']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('pills, muted text and the accent keep 4.5:1 in light and dark', async () => {
  for (const theme of ['light', 'dark']) {
    const p = await open({ device: PHONE, theme });
    try {
      await waitScreen(p, 'aujourdhui');
      const c = await p.page.evaluate(() => {
        const host = document.createElement('div');
        host.innerHTML = CapUI.groupHtml('Titre', ['good', 'warn', 'neutral', 'acc'].map((t) => CapUI.rowHtml({ title: t, sub: 'sous-titre', pill: CapUI.pillHtml(t, t) })).join(''))
          + CapUI.chipsHtml('c', [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], 'a') + CapUI.segHtml('s', [{ id: 'a', label: 'A', count: 3 }, { id: 'b', label: 'B', count: 12 }], 'a')
          + '<label class="search"><input id="probe-search" type="search" placeholder="Entreprise, poste…"></label>'
          + '<dl class="facts"><div><dt>Note</dt><dd>4</dd></div></dl><span class="cv-mark">CV</span>';
        document.querySelector('#main').append(host);
        const col = (el, k = 'color') => getComputedStyle(el)[k];
        const g = host.querySelector('.group-list');
        const out = {
          pills: [...host.querySelectorAll('.pill')].map((x) => [x.className, col(x), col(x, 'backgroundColor')]),
          sub: [col(host.querySelector('.row-sub')), col(g, 'backgroundColor')],
          gtitle: [col(host.querySelector('.group-title')), col(document.body, 'backgroundColor')],
          title: [col(host.querySelector('.row-title')), col(g, 'backgroundColor')],
          chipOn: [col(host.querySelector('.chips [aria-pressed=true]')), col(host.querySelector('.chips [aria-pressed=true]'), 'backgroundColor')],
          tab: [col(document.querySelector('#nav [aria-current=page]')), col(document.body, 'backgroundColor')],
          // a segment count off and on (the pressed one sits on its own white/grey button)
          segN: [col(host.querySelector('.seg [aria-pressed=false] .seg-n')), col(host.querySelector('.seg'), 'backgroundColor')],
          segNOn: [col(host.querySelector('.seg [aria-pressed=true] .seg-n')), col(host.querySelector('.seg [aria-pressed=true]'), 'backgroundColor')],
          placeholder: [getComputedStyle(host.querySelector('#probe-search'), '::placeholder').color, col(host.querySelector('.search'), 'backgroundColor')],
          factsDt: [col(host.querySelector('.facts dt')), col(host.querySelector('.facts div'), 'backgroundColor')],
          cvMark: [col(host.querySelector('.cv-mark')), col(host.querySelector('.cv-mark'), 'backgroundColor')],
        };
        host.remove();
        return out;
      });
      for (const [cls, fg, bg] of c.pills) assert.ok(contrast(fg, bg) >= 4.5, `${theme} ${cls}: ${contrast(fg, bg).toFixed(2)}`);
      for (const k of ['sub', 'gtitle', 'title', 'chipOn', 'tab', 'segN', 'segNOn', 'placeholder', 'factsDt', 'cvMark']) assert.ok(contrast(...c[k]) >= 4.5, `${theme} ${k}: ${contrast(...c[k]).toFixed(2)} (${c[k]})`);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('CapApp.openApp opens the offer sheet from any tab, without leaving it', async () => {
  const p = await open({ device: DESKTOP });
  try {
    for (const r of ['candidatures', 'documents', 'aujourdhui']) {
      await p.page.evaluate((h) => { location.hash = h; }, r);
      await waitScreen(p, r);
      await p.page.evaluate(() => CapApp.openApp(7));
      await p.page.locator('#app-detail').waitFor();
      assert.match(await p.page.locator('#app-detail').innerText(), /Gamma Corp/);
      assert.equal(await p.page.evaluate(() => location.hash), `#${r}`);
      await p.page.keyboard.press('Escape');
      assert.equal(await p.page.locator('#app-detail').count(), 0);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // asked before the data is there: the sheet opens once the snapshot arrives
  const q = await open({ device: DESKTOP, manualStart: true });
  try {
    await q.page.evaluate(() => { CapApp.openApp(7); CapApp.connect(); });
    await q.page.locator('#app-detail').waitFor();
    assert.match(await q.page.locator('#app-detail').innerText(), /Gamma Corp/);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('the stub screens gate on the data: loading, empty, then their body', async () => {
  const p = await open({ device: PHONE, docs: {} });
  try {
    for (const r of ['aujourdhui', 'candidatures', 'documents']) {
      await p.page.evaluate((h) => { location.hash = h; }, r);
      await p.page.waitForFunction((n) => document.querySelector(`#screen-${n} .screen-body`).dataset.view === 'gate-empty', r);
      assert.ok(await p.page.locator(`#screen-${r} .empty`).isVisible(), r);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- opening: <html class="cap-boot"> hides #stage (CSS, motion allowed) until the first data and the stored prefs
// are known; app.js lifts it then, or after BOOT_MS (1 s) without an answer; a CSS failsafe shows it after 1.5 s if
// app.js never runs. A veil that never lifts would hide the whole page.
const booting = (p) => p.page.evaluate(() => document.documentElement.classList.contains('cap-boot'));
const stageOpacity = (p) => p.page.evaluate(() => getComputedStyle(document.getElementById('stage')).opacity);
// Records when the veil lifts (performance.now(), from the start of the navigation).
const recordLift = () => {
  window.__liftAt = null;
  document.addEventListener('DOMContentLoaded', () => { window.__dcl = performance.now(); }); // app.js (the last script) has run
  const mo = new MutationObserver(() => {
    const h = document.documentElement;
    if (h && !h.classList.contains('cap-boot') && window.__liftAt === null) { window.__liftAt = performance.now(); mo.disconnect(); }
  });
  mo.observe(document, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true });
};

test('opening: the stage shows as soon as the data and the stored prefs are known (no visit needed), before the 1 s timer', async () => {
  const docs = structuredClone(DOCS);
  delete docs['settings/visite']; // the opening no longer waits for the last visit
  const p = await open({ device: PHONE, reducedMotion: false, docs, init: recordLift });
  try {
    await p.page.waitForFunction(() => !document.documentElement.classList.contains('cap-boot'));
    const at = await p.page.evaluate(() => window.__liftAt);
    const appAt = await p.page.evaluate(() => window.__dcl);
    assert.ok(at !== null && at - appAt < 900, `lifted ${Math.round(at - appAt)} ms after the scripts ran: by the data, not the timer`);
    await waitScreen(p, 'aujourdhui');
    await p.page.waitForFunction(() => document.getAnimations().length === 0 && !document.querySelector('.is-entering'));
    assert.equal(await stageOpacity(p), '1');
    assert.equal(await p.page.locator('#nav').isVisible(), true);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('opening with prefers-reduced-motion: the stage is shown at once and nothing animates', async () => {
  const p = await open({ device: PHONE, reducedMotion: true, manualStart: true });
  try {
    assert.equal(await booting(p), false, 'no veil under reduced motion, even before any data');
    assert.equal(await stageOpacity(p), '1');
    await p.page.evaluate(() => CapApp.connect());
    await waitScreen(p, 'aujourdhui');
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('stored « réduire les animations »: nothing animates at opening and the page is shown', async () => {
  const docs = { ...structuredClone(DOCS), 'settings/prefs': { weekly_goal: 3, reduced_motion: true } };
  const p = await open({ device: PHONE, reducedMotion: false, docs });
  try {
    await p.page.waitForFunction(() => document.documentElement.dataset.motion === 'reduce');
    await waitScreen(p, 'aujourdhui');
    await p.page.waitForTimeout(250);
    assert.equal(await booting(p), false);
    assert.equal(await stageOpacity(p), '1');
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no database answer: the page stops waiting after about 1 s and shows itself', async () => {
  const p = await open({ device: PHONE, reducedMotion: false, manualStart: true });
  try {
    assert.equal(await booting(p), true);
    assert.equal(await stageOpacity(p), '0');
    await p.page.waitForFunction(() => !document.documentElement.classList.contains('cap-boot'), null, { timeout: 2000 });
    assert.equal(await stageOpacity(p), '1');
    assert.equal(await p.page.locator('#nav').isVisible(), true);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('CSS failsafe: when app.js never runs, the page still shows itself after about 1.5 s', async () => {
  const p = await open({ device: PHONE, reducedMotion: false, block: /\/js\/app\.js$/ });
  try {
    assert.equal(await p.page.evaluate(() => typeof globalThis.CapApp), 'undefined');
    assert.equal(await booting(p), true);
    assert.equal(await stageOpacity(p), '0');
    await p.page.waitForFunction(() => getComputedStyle(document.getElementById('stage')).opacity === '1', null, { timeout: 2500 });
  } finally { await p.close(); }
});
