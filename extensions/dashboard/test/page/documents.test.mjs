// Documents (Task 12 of the refonte): every CV and letter in one place. Segments « CV » / « Lettres » with their counts,
// a grid of first pages (newest first, with the company and a state), one tap opens the viewer (« Télécharger »,
// « Ouvrir l'offre »). All data is fictitious.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, NOW } from './fixtures.mjs';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const SHOTS = process.env.CAP_SHOTS || null;

let server, browser, DOCS;
before(async () => { DOCS = fixtureDocs(); server = await startServer(); browser = await launchBrowser(); if (SHOTS) mkdirSync(SHOTS, { recursive: true }); });
after(async () => { await browser?.close(); await server?.close(); });

const appsPart = (docs) => docs[Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'))];
const appOf = (docs, num) => appsPart(docs).items.find((a) => a.num === num);
const blob = (n) => `/_blob/0123456789abcdef0123456789abc${String(n).padStart(3, '0')}`;
const PDF_OF = (n) => blob(900 + n);
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

// Fixture: 1 Acme (CV 2 pages + letter, ready, prepared 2026-11-21), 2 Borealis (CV, sent 10 Nov, no dossier, dated 9 Nov),
// 3 Cobalt SAS (CV + letter, ready and validated, prepared 25 Nov, still Evaluated), 4 Delta Labs (letter only, sent 25 Nov),
// 5 Echo (no image at all: never shown).
function docsFor() {
  const d = structuredClone(DOCS);
  const set = (n, patch) => Object.assign(appOf(d, n), patch);
  const dossier = (n, patch) => Object.assign(appOf(d, n).dossier || (appOf(d, n).dossier = { state: 'pret' }), patch);
  dossier(1, { letter_url: PDF_OF(1), letter_pages: [blob(11)] });
  set(2, { cv_pages: [blob(21)], cv_url: PDF_OF(2) });
  set(3, { status: 'Evaluated', applied_on: null, cv_pages: [blob(31), blob(32)], cv_url: PDF_OF(3) });
  appOf(d, 3).dossier = { state: 'pret', prepared_at: '2026-11-25T08:00:00Z', validated_at: '2026-11-26T09:00:00.000Z', letter_url: PDF_OF(33), letter_pages: [blob(34)] };
  set(4, { dossier: { state: 'pret', prepared_at: '2026-11-24T08:00:00Z', letter_url: PDF_OF(4), letter_pages: [blob(41)] } });
  return d;
}
async function open({ docs = docsFor(), device = PHONE, downloads, ...rest } = {}) {
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'null' }, ...(downloads ? { downloads } : {}) };
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, device, fake, hash: 'documents', ...rest });
  await p.context.route(/\/_blob\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    const pdf = [1, 2, 3, 33, 4].some((n) => path === PDF_OF(n));
    return pdf ? route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF })
      : route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(PNG_1PX, 'base64') });
  });
  p.page.setDefaultTimeout(5000);
  await p.page.waitForFunction(() => document.querySelector('#screen-documents .screen-body')?.dataset.view === 'documents');
  return p;
}
const B = '#screen-documents .screen-body';
const shot = async (p, name) => { if (SHOTS) await p.page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false }); };
const cards = (p) => p.page.locator(`${B} .doc-card`).evaluateAll((l) => l.map((c) => [Number(c.dataset.num), c.querySelector('.doc-co').innerText, c.querySelector('.doc-st').innerText]));

test('counts and order', async () => {
  const p = await open();
  try {
    const seg = p.page.locator(`${B} .seg button`);
    assert.deepEqual(await seg.evaluateAll((l) => l.map((b) => [b.dataset.id, b.innerText.replace(/\s+/g, ' ').trim(), b.getAttribute('aria-pressed')])),
      [['cv', 'CV 3', 'true'], ['lettres', 'Lettres 3', 'false']]);
    // newest first by prepared_at, else date: Cobalt (25 Nov), Acme (21 Nov), Borealis (9 Nov); Echo has no image
    assert.deepEqual(await cards(p), [[3, 'Cobalt SAS', 'Validé'], [1, 'Acme', 'Prêt, à relire'], [2, 'Borealis', 'Envoyé le 10 nov.']]);
    assert.deepEqual(await p.page.locator(`${B} .doc-card img`).evaluateAll((l) => l.map((i) => i.getAttribute('src'))), [blob(31), '/_blob/0123456789abcdef0123456789abcd01', blob(21)]);
    await p.page.locator(`${B} .seg button[data-id=lettres]`).click();
    assert.deepEqual(await cards(p), [[3, 'Cobalt SAS', 'Validé'], [4, 'Delta Labs', 'Envoyé le 25 nov.'], [1, 'Acme', 'Prêt, à relire']]);
    assert.equal(await p.page.locator(`${B} .seg button[data-id=lettres]`).getAttribute('aria-pressed'), 'true');
    assert.equal(await p.page.locator('a[href*="_blob"], object, embed').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no image: not shown; hostile pages are never an image source; empty tab says so', async () => {
  const d = docsFor();
  appOf(d, 2).cv_pages = ['javascript:alert(1)', 'https://evil.example/p.png'];
  appOf(d, 1).cv_pages = ['/_blob/../x', blob(61)];
  const p = await open({ docs: d });
  try {
    assert.deepEqual((await cards(p)).map((c) => c[0]), [3, 1]);
    assert.deepEqual(await p.page.locator(`${B} .doc-card img`).evaluateAll((l) => l.map((i) => i.getAttribute('src'))), [blob(31), blob(61)]);
  } finally { await p.close(); }
  const e = docsFor();
  for (const a of appsPart(e).items) { a.cv_pages = []; if (a.dossier) a.dossier.letter_pages = []; }
  const q = await open({ docs: e });
  try {
    assert.equal(await q.page.locator(`${B} .doc-card`).count(), 0);
    assert.match(await q.page.locator(B).innerText(), /Aucun document/);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('viewer opens with download and open offer', async () => {
  const p = await open({ downloads: { mode: 'ok' } });
  try {
    const card = p.page.locator(`${B} .doc-card[data-num="1"]`);
    await card.click();
    const dlg = p.page.locator('#doc-viewer[role=dialog]');
    const view = dlg.locator('.cv-view[data-view=cv]');
    await view.waitFor();
    assert.deepEqual(await view.locator('img').evaluateAll((l) => l.map((i) => i.getAttribute('src'))), ['/_blob/0123456789abcdef0123456789abcd01', '/_blob/0123456789abcdef0123456789abcd02']);
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('cv-back')), true);
    const dl = view.locator('[data-act=download]');
    await dl.waitFor();
    assert.equal(await dl.innerText(), 'Télécharger');
    await dl.click();
    await p.page.waitForFunction(() => window.__downloads.length === 1);
    assert.equal((await p.page.evaluate(() => window.__downloads))[0].filename, 'CV-Acme.pdf');
    // Escape closes; the focus returns to the card
    await p.page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    assert.equal(await p.page.evaluate(() => document.activeElement?.dataset.num), '1');
    // the letter: its own file name; Ouvrir l'offre opens the sheet of that application
    await p.page.locator(`${B} .seg button[data-id=lettres]`).click();
    await p.page.locator(`${B} .doc-card[data-num="1"]`).click();
    await dlg.locator('[data-act=download]').click();
    await p.page.waitForFunction(() => window.__downloads.length === 2);
    assert.equal((await p.page.evaluate(() => window.__downloads))[1].filename, 'Lettre-Acme.pdf');
    const open = dlg.locator('[data-act=offer]');
    assert.equal((await open.innerText()).trim(), 'Ouvrir l\'offre');
    await open.click();
    await p.page.locator('#app-detail[role=dialog] .fiche[data-num="1"]').waitFor();
    assert.equal(await dlg.count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // where the host cannot save files: no « Télécharger »; a page that fails to load becomes a message
  const q = await open();
  try {
    await q.context.route(/\/_blob\//, (route) => (new URL(route.request().url()).pathname === '/_blob/0123456789abcdef0123456789abcd02'
      ? route.fulfill({ status: 404, body: 'x' }) : route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(PNG_1PX, 'base64') })));
    await q.page.locator(`${B} .doc-card[data-num="1"]`).click();
    const view = q.page.locator('#doc-viewer .cv-view');
    await view.waitFor();
    await view.locator('.cv-page').nth(1).scrollIntoViewIfNeeded();
    await q.page.waitForFunction(() => document.querySelectorAll('#doc-viewer .cv-missing').length === 1);
    await q.page.waitForTimeout(50);
    assert.equal(await view.locator('[data-act=download]').count(), 0);
    assert.equal(await view.locator('[data-act=offer]').count(), 1);
  } finally { await q.close(); }
});

test('grid columns at 390 and 1280', async () => {
  const cols = (p) => p.page.locator(`${B} .docs-grid`).evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
  const small = (p) => p.page.evaluate((sel) => [...document.querySelectorAll(`${sel} :is(button, a[href])`)].filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.height < 44; }).map((e) => e.className), B);
  const over = (p) => p.page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  const a = await open({ device: PHONE });
  try {
    assert.equal(await cols(a), 2);
    assert.deepEqual(await small(a), []);
    assert.equal(await over(a), false);
    await shot(a, 'documents-390-grid');
    await a.page.locator(`${B} .doc-card`).first().click();
    await a.page.locator('#doc-viewer .cv-view').waitFor();
    await a.page.waitForTimeout(150);
    await shot(a, 'documents-390-viewer');
    assert.equal(await over(a), false);
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); }
  for (const [w, lo, hi] of [[900, 4, 4], [1100, 5, 5], [1440, 6, 6]]) {
    const w9 = await open({ device: { width: w, height: 800 } });
    try { const n = await cols(w9); assert.ok(n >= lo && n <= hi && n >= 4 && n <= 6, `columns ${n} at ${w}px`); assert.deepEqual(await small(w9), []); } finally { await w9.close(); }
  }
  const b = await open({ device: DESKTOP });
  try {
    const n = await cols(b);
    assert.ok(n >= 4 && n <= 6, `columns ${n}`);
    assert.deepEqual(await small(b), []);
    await shot(b, 'documents-1280-grid');
    await b.page.locator(`${B} .doc-card`).first().click();
    await b.page.locator('#doc-viewer .cv-view').waitFor();
    await b.page.waitForTimeout(150);
    await shot(b, 'documents-1280-viewer');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); }
});

test('a dossier to check or being redone reads « À revoir »; an offer given up before it was sent is not shown', async () => {
  const d = docsFor();
  Object.assign(appOf(d, 1).dossier, { state: 'a_verifier', check_reasons: ['un chiffre à confirmer'] });
  Object.assign(appOf(d, 3).dossier, { state: 'a_refaire', validated_at: null });
  // Borealis given up after it was sent stays; Echo given up before it was sent, with a CV, is not shown
  Object.assign(appOf(d, 2), { status: 'Discarded' });
  Object.assign(appOf(d, 5), { status: 'Discarded', applied_on: null, cv_pages: [blob(51)], cv_url: PDF_OF(5) });
  const p = await open({ docs: d });
  try {
    assert.deepEqual(await cards(p), [[3, 'Cobalt SAS', 'À revoir'], [1, 'Acme', 'À revoir'], [2, 'Borealis', 'Envoyé le 10 nov.']]);
    assert.equal(await p.page.locator(`${B} .doc-card[data-num="5"]`).count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('the viewer dialog is named by its heading', async () => {
  const p = await open();
  try {
    await p.page.locator(`${B} .doc-card[data-num="3"]`).click();
    const dlg = p.page.locator('#doc-viewer[role=dialog]');
    await dlg.waitFor();
    const named = await p.page.evaluate(() => {
      const d = document.getElementById('doc-viewer');
      const h = document.getElementById(d.getAttribute('aria-labelledby'));
      return h && d.contains(h) ? [h.tagName, h.textContent] : null;
    });
    assert.deepEqual(named, ['H2', 'CV Cobalt SAS']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});
