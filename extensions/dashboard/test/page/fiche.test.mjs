// The lighter offer sheet (Task 10 of the refonte): top bar (Retour, « Voir l'annonce »), head (logo, role, company,
// score), fact chips, the actions of the dossier's state (through CapWake), « Ton dossier » (CV and letter thumbnails,
// the page viewer with « Télécharger »), « Pour le formulaire » (tap to copy; a missing value is a field to fill,
// never guessed), « À savoir avant d'envoyer », « Contact ». A dialog on a phone (CapFiche.open), the pane of the
// Offres split view from 900px (CapFiche.mount / show). All data is fictitious.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, NOW } from './fixtures.mjs';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const SHOTS = process.env.CAP_SHOTS || null; // a directory: screenshots are written there

let server, browser, DOCS;
before(async () => { DOCS = fixtureDocs(); server = await startServer(); browser = await launchBrowser(); if (SHOTS) mkdirSync(SHOTS, { recursive: true }); });
after(async () => { await browser?.close(); await server?.close(); });

// ---- fixtures: the export of the test data root, patched per test ----
const meta = (docs) => docs['snapshot/meta'];
const appsPart = (docs) => docs[Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'))];
const appOf = (docs, num) => appsPart(docs).items.find((a) => a.num === num);
const patchApp = (docs, num, patch) => { Object.assign(appOf(docs, num), patch); return docs; };
const patchDossier = (docs, num, patch) => { Object.assign(appOf(docs, num).dossier, patch); return docs; };
const docsWith = (fn) => { const d = structuredClone(DOCS); fn(d); return d; };
const LETTER_URL = '/_blob/0123456789abcdef0123456789abcd10';
const LETTER_PAGES = ['/_blob/0123456789abcdef0123456789abcd11'];
const CV_PAGES = ['/_blob/0123456789abcdef0123456789abcd01', '/_blob/0123456789abcdef0123456789abcd02']; // fixture app 1
const CV_URL = '/_blob/0123456789abcdef0123456789abcdef';
// app 1: a ready dossier (pret, not validated) of an Evaluated offer scored 4.2, with a letter to view and download
const readyDocs = () => docsWith((d) => patchDossier(d, 1, { letter_url: LETTER_URL, letter_pages: LETTER_PAGES }));
// app 1 without a dossier, never asked for (the fixture's prep request and CV pages removed)
const noDossierDocs = (score = 4.2) => docsWith((d) => patchApp(d, 1, { dossier: null, score, cv_pages: [], prep_requested_at: null }));
const validatedDocs = () => docsWith((d) => patchDossier(d, 1, { validated_at: '2026-11-26T09:00:00.000Z' }));

// A tiny white A4-shaped PNG (124x175), built here so no binary fixture lives in the repo.
function tinyPng(w = 124, h = 175) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0xff)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = tinyPng();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

// navigator.clipboard stand-in: records the text; rejects while window.__clipFail is true
function clipboardStub() {
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { if (window.__clipFail) throw new DOMException('denied', 'NotAllowedError'); window.__copied.push(t); } } });
}

async function open(opts = {}) {
  const { docs = readyDocs(), comments, downloads, device = PHONE, hash = 'offres', ...rest } = opts;
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'null' }, ...(comments ? { comments } : {}), ...(downloads ? { downloads } : {}) };
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, device, fake, hash, init: clipboardStub, ...rest });
  p.page.setDefaultTimeout(5000);
  p.dialogs = [];
  p.page.on('dialog', (d) => { p.dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  p.blobs = [];
  await p.context.route(/\/_blob\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    p.blobs.push(path);
    if (path === CV_URL || path === LETTER_URL) return route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF });
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
  await p.page.waitForFunction((h) => { const b = document.querySelector(`#screen-${h} .screen-body`); return b && b.dataset.view && !b.dataset.view.startsWith('gate-loading'); }, hash);
  return p;
}
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 80)));
const shot = async (p, name) => { if (SHOTS) await p.page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false }); };
const reqs = (p) => p.page.evaluate(() => Object.entries(window.__fake.db.docs).filter(([k]) => k.startsWith('requests/')).map(([k, v]) => ({ id: k.slice(9), ...v })));
const sent = (p) => p.page.evaluate(() => window.__sent);
const copied = (p) => p.page.evaluate(() => window.__copied);
const toast = (p, text) => p.page.waitForFunction((t) => [...document.querySelectorAll('#toasts .toast')].some((x) => x.textContent === t), text);
async function sheet(p, num) {
  await p.page.evaluate((n) => CapApp.openApp(n), num);
  const dlg = p.page.locator('#app-detail[role=dialog]');
  await dlg.locator(`.fiche[data-num="${num}"]`).waitFor();
  return dlg;
}
const secs = (loc) => loc.locator('.fiche [data-sec]').evaluateAll((l) => l.filter((e) => !e.hidden && e.closest('.fiche-main')).map((e) => e.dataset.sec));
const line = (loc) => loc.locator('[data-sec=actions] .fiche-req');
const act = (loc, name) => loc.locator(`[data-sec=actions] [data-act=${name}]`);

// Every interactive control of the sheet is at least 44px tall; nothing passes the right edge.
const tooSmall = (sel) => [...document.querySelectorAll(`${sel} :is(button, a[href], summary, select, input, textarea)`)]
  .map((el) => ({ el, r: el.getBoundingClientRect() }))
  .filter(({ r }) => r.width > 0 && r.height > 0 && r.height < 44)
  .map(({ el, r }) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.textContent.trim().slice(0, 20)}" ${Math.round(r.height)}px`);
const overflow = (sel) => {
  const W = document.documentElement.clientWidth;
  const bad = [];
  for (const el of document.querySelectorAll(`${sel} *`)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (el.closest('.sr-only')) continue;
    if (r.right > W + 1 || r.left < -1) bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} [${Math.round(r.left)}, ${Math.round(r.right)}]`);
  }
  return { sw: document.documentElement.scrollWidth, W, bad: bad.slice(0, 6) };
};

test('actions follow dossier state', async () => {
  // 1. no dossier: « Préparer le dossier »
  let p = await open({ docs: noDossierDocs() });
  try {
    const dlg = await sheet(p, 1);
    assert.deepEqual(await secs(dlg), ['top', 'head', 'facts', 'actions', 'form', 'know'], 'no dossier: no thumbnails, no contact');
    assert.deepEqual(await dlg.locator('[data-sec=actions] button').allInnerTexts(), ['Préparer le dossier']);
    await shot(p, 'fiche-390-sans-dossier');
    await act(dlg, 'prepare').click();
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.state]), [['preparer', 1, 'pending']]);
    assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
    assert.equal(await act(dlg, 'prepare').count(), 0, 'the button gives way to the state of the request');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // 2. a ready dossier, not validated: « Valider » and « Retoucher »
  p = await open();
  try {
    const dlg = await sheet(p, 1);
    assert.deepEqual(await secs(dlg), ['top', 'head', 'facts', 'actions', 'dossier', 'form', 'know', 'contact']);
    assert.deepEqual(await dlg.locator('[data-sec=actions] button').allInnerTexts(), ['Valider', 'Retoucher']);
    await shot(p, 'fiche-390-dossier-pret');
    // « Retoucher »: a text field, then one retouche request, woken
    await act(dlg, 'retouche').click();
    const field = dlg.getByLabel('Ce qu\'il faut retoucher');
    await field.fill('Mettre le projet le plus récent en avant');
    await dlg.locator('[data-sec=actions] form [type=submit]').click();
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    let rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.text]), [['retouche', 1, 'Mettre le projet le plus récent en avant']]);
    assert.equal((await sent(p)).length, 1);
    assert.equal(await act(dlg, 'validate').count(), 0, 'a retouche asked for: nothing to validate as it is');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  p = await open();
  try {
    const dlg = await sheet(p, 1);
    await act(dlg, 'validate').click();
    // validated at once: « J'ai postulé » and the discreet « Annuler la validation »
    await act(dlg, 'applied').waitFor();
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.prepared_at]), [['valider', 1, '2026-11-21T07:52:00Z']]);
    assert.equal((await sent(p)).length, 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // 3. validated: « J'ai postulé » (status Applied, woken) and « Annuler la validation »
  p = await open({ docs: validatedDocs() });
  try {
    const dlg = await sheet(p, 1);
    assert.deepEqual(await dlg.locator('[data-sec=actions] :is(button, a)').allInnerTexts(), ['J\'ai postulé', 'Annuler la validation']);
    assert.match(await act(dlg, 'unvalidate').getAttribute('class'), /fiche-link/);
    await shot(p, 'fiche-390-validee');
    await act(dlg, 'applied').evaluate((b) => { b.click(); b.click(); });
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.from_status, r.to_status]), [['status', 1, 'Evaluated', 'Applied']]);
    assert.equal((await sent(p)).length, 1, 'a double tap: one request, one wake');
    assert.equal(await act(dlg, 'applied').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // « Annuler la validation » writes devalider; Claude not reachable: the routine will do it
  p = await open({ docs: validatedDocs(), comments: { can: 'no_session' } });
  try {
    const dlg = await sheet(p, 1);
    await act(dlg, 'unvalidate').click();
    await line(dlg).filter({ hasText: 'Ce sera fait à la routine de demain matin' }).waitFor();
    assert.deepEqual((await reqs(p)).map((r) => r.type), ['devalider']);
    assert.deepEqual(await dlg.locator('[data-sec=actions] button').allInnerTexts(), ['Valider', 'Retoucher']);
    assert.deepEqual(await sent(p), []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // 4. sent: the status pill and its date; a follow-up due: « Relancer », its text with « Copier », « J'ai relancé »
  p = await open();
  try {
    const dlg = await sheet(p, 2);
    const acts = dlg.locator('[data-sec=actions]');
    assert.equal(await acts.locator('.pill').innerText(), 'Envoyée');
    assert.match(await acts.innerText(), /le \d+ \S+/);
    // « Mettre à jour » (its four statuses folded), then « Relancer »
    assert.deepEqual(await acts.locator('button:visible').allInnerTexts(), ['Mettre à jour', 'Relancer']);
    assert.equal(await acts.locator('.fiche-relance').count(), 0, 'the text shows only after « Relancer »');
    await shot(p, 'fiche-390-envoyee');
    await act(dlg, 'relance').click();
    const box = acts.locator('.fiche-relance');
    await box.waitFor();
    assert.match(await box.innerText(), /Je me permets de revenir vers vous/);
    await act(dlg, 'relance-copy').click();
    await toast(p, 'Copié');
    assert.match((await copied(p))[0], /^Bonjour,\n\nJe me permets/);
    await act(dlg, 'relanced').click();
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    assert.deepEqual((await reqs(p)).map((r) => [r.type, r.ref]), [['relance', 2]]);
    await shot(p, 'fiche-390-relance');
    // a sent row without a follow-up due: the pill and the date, « Mettre à jour » only
    await p.page.keyboard.press('Escape');
    const d3 = await sheet(p, 3);
    assert.deepEqual(await d3.locator('[data-sec=actions] button:visible').allInnerTexts(), ['Mettre à jour']);
    assert.equal(await d3.locator('[data-sec=actions] .pill').innerText(), 'Envoyée');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // the state of a request written elsewhere: pending, applied (no dossier yet), refused (the button comes back)
  for (const [state, extra, want, button] of [
    // asked before this page load: its wake is not known here (CapUI.requestLine)
    ['pending', {}, 'Demandé', false],
    ['applied', { applied_at: '2026-11-27T08:30:00.000Z' }, 'En cours', false],
    ['rejected', { applied_at: '2026-11-27T08:30:00.000Z', reason: 'offre sans note : la routine ne la préparera pas' }, 'Refusée : offre sans note : la routine ne la préparera pas', true],
  ]) {
    const docs = noDossierDocs();
    docs['requests/x1'] = { type: 'preparer', ref: 1, created_at: '2026-11-27T08:00:00.000Z', state, ...extra };
    const q = await open({ docs });
    try {
      const dlg = await sheet(q, 1);
      assert.equal(await line(dlg).innerText(), want, state);
      assert.equal(await act(dlg, 'prepare').count(), button ? 1 : 0, state);
      assert.deepEqual(q.errors, []);
    } finally { await q.close(); }
  }
  // a dossier asked for and recorded (prep_requested_at), not prepared yet: « En cours »
  const r = await open({ docs: docsWith((d) => patchApp(d, 1, { dossier: null })) });
  try {
    const dlg = await sheet(r, 1);
    assert.equal(await line(dlg).innerText(), 'En cours');
    assert.equal(await act(dlg, 'prepare').count(), 0);
  } finally { await r.close(); }
  // a retouche already applied, the dossier being redone (a_refaire): « En cours »
  const q = await open({ docs: docsWith((d) => patchDossier(d, 1, { state: 'a_refaire', retouche_pending: true })) });
  try {
    const dlg = await sheet(q, 1);
    assert.equal(await line(dlg).innerText(), 'En cours');
    assert.equal(await dlg.locator('[data-sec=actions] button').count(), 0);
  } finally { await q.close(); }
});

test('prepare under 4 asks confirmation first', async () => {
  const p = await open({ docs: noDossierDocs(3.6) });
  try {
    const dlg = await sheet(p, 1);
    await act(dlg, 'prepare').click();
    const ask = dlg.locator('[data-sec=actions] .fiche-confirm');
    await ask.waitFor();
    assert.equal(await ask.locator('p').innerText(), 'Note 3,6/5, sous ton seuil de 4 : préparer quand même ?');
    assert.deepEqual(await reqs(p), [], 'nothing written before the answer');
    assert.equal(await p.page.evaluate(() => document.activeElement?.dataset.act), 'prepare-yes');
    await act(dlg, 'prepare-no').click();
    await act(dlg, 'prepare').waitFor();
    assert.equal(await p.page.evaluate(() => document.activeElement?.dataset.act), 'prepare');
    assert.deepEqual(await reqs(p), []);
    await act(dlg, 'prepare').click();
    await act(dlg, 'prepare-yes').evaluate((b) => { b.click(); b.click(); });
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref]), [['preparer', 1]]);
    assert.equal((await sent(p)).length, 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // 4.0 and up: no question
  const q = await open({ docs: noDossierDocs(4.0) });
  try {
    const dlg = await sheet(q, 1);
    await act(dlg, 'prepare').click();
    await line(dlg).waitFor();
    assert.equal(await dlg.locator('.fiche-confirm').count(), 0);
    assert.deepEqual((await reqs(q)).map((r) => r.type), ['preparer']);
  } finally { await q.close(); }
});

// ---- « Préparer quand même »: an offer seen only on an aggregator (snapshot unconfirmed: true) ----
const NOTE_UNCONFIRMED = "Annonce vue seulement sur un site d'annonces, pas sur le site de l'employeur : elle est peut-être déjà pourvue.";
const ASK_UNCONFIRMED = "Préparer le dossier même si l'annonce n'est pas confirmée chez l'employeur ?";
const unconfirmedDocs = (score = 4.2) => docsWith((d) => patchApp(d, 1, { dossier: null, score, cv_pages: [], prep_requested_at: null, unconfirmed: true }));
const focused = (p) => p.page.evaluate(() => document.activeElement?.dataset.act);

test('an unconfirmed offer: the note and « Préparer quand même », a confirmation, then a forced request', async () => {
  for (const device of [PHONE, DESKTOP]) {
    const p = await open({ docs: unconfirmedDocs(), device });
    try {
      const dlg = await sheet(p, 1);
      const acts = dlg.locator('[data-sec=actions]');
      assert.equal(await acts.locator('.fiche-note').innerText(), NOTE_UNCONFIRMED);
      assert.deepEqual(await acts.locator('button').allInnerTexts(), ['Préparer quand même']);
      assert.equal(await act(dlg, 'prepare').count(), 0, 'no « Préparer le dossier »');
      // the note comes first, then the button
      assert.ok(await acts.evaluate((el) => {
        const n = el.querySelector('.fiche-note'), b = el.querySelector('[data-act=prepare-force]');
        return !!(n.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      }));
      assert.equal(await act(dlg, 'prepare-force').getAttribute('class'), 'btn btn-acc', 'the same style as « Préparer le dossier »');
      assert.deepEqual(await p.page.evaluate(tooSmall, '#app-detail [data-sec=actions]'), []);
      await shot(p, `fiche-${device.width}-non-confirmee`);
      // a tap asks first; nothing is written before the answer
      await act(dlg, 'prepare-force').click();
      const ask = acts.locator('.fiche-confirm');
      await ask.waitFor();
      assert.equal(await ask.locator('p').innerText(), ASK_UNCONFIRMED);
      assert.deepEqual(await ask.locator('button').allInnerTexts(), ['Préparer quand même', 'Annuler']);
      assert.deepEqual(await p.page.evaluate(tooSmall, '#app-detail [data-sec=actions]'), []);
      assert.deepEqual(await reqs(p), []);
      assert.equal(await focused(p), 'prepare-force-yes');
      await shot(p, `fiche-${device.width}-non-confirmee-question`);
      // « Annuler »: back to the note and the button
      await act(dlg, 'prepare-no').click();
      await act(dlg, 'prepare-force').waitFor();
      assert.equal(await focused(p), 'prepare-force');
      assert.equal(await acts.locator('.fiche-note').count(), 1);
      assert.deepEqual(await reqs(p), []);
      // confirmed: one request, force_unconfirmed: true
      await act(dlg, 'prepare-force').click();
      await act(dlg, 'prepare-force-yes').evaluate((b) => { b.click(); b.click(); });
      await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
      const rs = await reqs(p);
      assert.deepEqual(rs.map((r) => [r.type, r.ref, r.force_unconfirmed, r.state]), [['preparer', 1, true, 'pending']]);
      assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
      assert.equal(await act(dlg, 'prepare-force').count(), 0, 'the button gives way to the state of the request');
      assert.equal(await acts.locator('.fiche-confirm').count(), 0);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('an unconfirmed offer under 4/5 asks one question only, the unconfirmed one', async () => {
  const p = await open({ docs: unconfirmedDocs(3.6) });
  try {
    const dlg = await sheet(p, 1);
    await act(dlg, 'prepare-force').click();
    const ask = dlg.locator('[data-sec=actions] .fiche-confirm');
    await ask.waitFor();
    assert.equal(await ask.locator('p').innerText(), ASK_UNCONFIRMED);
    assert.equal(await act(dlg, 'prepare-yes').count(), 0, 'no score question');
    await act(dlg, 'prepare-force-yes').click();
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.force_unconfirmed]), [['preparer', 1, true]]);
    assert.equal(await dlg.locator('.fiche-confirm').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a confirmed offer keeps « Préparer le dossier », with no note, and its request carries no flag', async () => {
  const p = await open({ docs: docsWith((d) => patchApp(d, 1, { dossier: null, score: 4.2, cv_pages: [], prep_requested_at: null, unconfirmed: false })) });
  try {
    const dlg = await sheet(p, 1);
    assert.deepEqual(await dlg.locator('[data-sec=actions] button').allInnerTexts(), ['Préparer le dossier']);
    assert.equal(await dlg.locator('[data-sec=actions] .fiche-note').count(), 0);
    await act(dlg, 'prepare').click();
    await line(dlg).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref]), [['preparer', 1]]);
    assert.equal(Object.hasOwn(rs[0], 'force_unconfirmed'), false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an unconfirmed offer refused before: the note, « Préparer quand même » and the refusal line', async () => {
  const docs = unconfirmedDocs();
  docs['requests/x1'] = { type: 'preparer', ref: 1, created_at: '2026-11-27T08:00:00.000Z', state: 'rejected', applied_at: '2026-11-27T08:30:00.000Z',
    reason: "annonce non confirmée chez l'employeur : utilise « Préparer quand même »" };
  const p = await open({ docs });
  try {
    const dlg = await sheet(p, 1);
    assert.equal(await dlg.locator('[data-sec=actions] .fiche-note').innerText(), NOTE_UNCONFIRMED);
    assert.equal(await act(dlg, 'prepare-force').count(), 1);
    assert.equal(await line(dlg).innerText(), "Refusée : annonce non confirmée chez l'employeur : utilise « Préparer quand même »");
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('form rows copy and missing value writes kit', async () => {
  const docs = readyDocs();
  appOf(docs, 1).dossier.answers.push({ q: 'Pourquoi nous ?', a: 'Votre produit sert les équipes de terrain. Je veux y contribuer.', a_short: 'Le produit.', origin: null });
  const p = await open({ docs });
  try {
    const dlg = await sheet(p, 1);
    const form = dlg.locator('[data-sec=form]');
    assert.equal(await form.locator('.group-title').innerText(), 'Pour le formulaire');
    const rows = await form.locator('.form-row').evaluateAll((l) => l.map((r) => [r.querySelector('.form-label').textContent, r.querySelector('.form-value').textContent]));
    assert.deepEqual(rows, [
      ['Disponibilité', '30 jours'],
      ['Prétentions', 'Autour de 42 k€ brut annuel, selon le périmètre.'],
      ['Mobilité', 'À remplir'],
      ['Source', 'Site de l\'entreprise'],
      ['Pourquoi Acme ?', '2 phrases'],
      ['Prétentions ?', 'Autour de 42 k€.'],
    ]);
    // tap to copy: the exact value, « Copié »
    await form.locator('.form-row', { hasText: 'Disponibilité' }).click();
    await toast(p, 'Copié');
    await form.locator('.form-row', { hasText: 'Pourquoi Acme' }).click();
    await form.locator('.form-row', { hasText: 'Prétentions ?' }).click();
    await p.page.waitForFunction(() => window.__copied.length === 3);
    assert.deepEqual(await copied(p), ['30 jours', 'Votre produit sert les équipes de terrain. Je veux y contribuer.', 'Autour de 42 k€.']);
    // a missing value: a field (never a guess); what is typed is copied and kept (kit request, woken)
    const mob = form.locator('.form-row[data-fill=mobility]');
    assert.match(await mob.locator('.form-value').getAttribute('class'), /is-empty/);
    await mob.click();
    const input = form.getByLabel('Mobilité');
    await input.waitFor();
    assert.equal(await input.inputValue(), '');
    await input.fill('Mobile dans toute la région');
    await form.locator('form[data-key=mobility] [type=submit]').click();
    await form.locator('.form-row', { hasText: 'Mobile dans toute la région' }).waitFor();
    await form.locator('.fiche-req', { hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.key, r.value]), [['kit', 'mobility', 'Mobile dans toute la région']]);
    assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
    assert.equal((await copied(p)).at(-1), 'Mobile dans toute la région');
    // an empty field is refused before anything is written
    await p.page.keyboard.press('Escape');
    const d2 = await sheet(p, 1);
    assert.equal(await d2.locator('[data-sec=form] .form-row', { hasText: 'Mobile dans toute la région' }).count(), 1, 'kept until the next sync');
    // a refused clipboard: the full text shows, selected, and the error says so
    await p.page.evaluate(() => { window.__clipFail = true; });
    await d2.locator('[data-sec=form] .form-row', { hasText: 'Pourquoi Acme' }).click();
    await toast(p, 'Copie impossible : sélectionnez le texte.');
    assert.equal(await p.page.evaluate(() => getSelection().toString()), 'Votre produit sert les équipes de terrain. Je veux y contribuer.');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // an old snapshot without kit: the three kit rows are fields; an empty value writes nothing
  const docs2 = readyDocs();
  delete meta(docs2).kit;
  const q = await open({ docs: docs2, comments: { can: 'no_session' } });
  try {
    const dlg = await sheet(q, 1);
    const form = dlg.locator('[data-sec=form]');
    assert.deepEqual(await form.locator('.form-row[data-fill]').evaluateAll((l) => l.map((r) => r.dataset.fill)), ['notice', 'salary_sentence', 'mobility', 'why']);
    await form.locator('.form-row[data-fill=notice]').click();
    await form.locator('form[data-key=notice] [type=submit]').click();
    await form.locator('form[data-key=notice] .req-err').waitFor();
    assert.deepEqual(await reqs(q), []);
    await form.getByLabel('Disponibilité').fill('Sous un mois');
    await form.locator('form[data-key=notice] [type=submit]').click();
    await form.locator('.fiche-req', { hasText: 'Ce sera fait à la routine de demain matin' }).waitFor();
    assert.deepEqual((await reqs(q)).map((r) => [r.key, r.value]), [['notice', 'Sous un mois']]);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('no a_short, no strategy, no map', async () => {
  const p = await open({ docs: docsWith((d) => patchApp(d, 1, { commune: 'Bourg-Exemple' })) });
  try {
    const dlg = await sheet(p, 1);
    const text = await dlg.innerText();
    assert.doesNotMatch(text, /Sous un mois|Courte|Standard|Champs fixes|Kit de copier-coller|Stratégie|Preuves|Mots-clés|Google Maps|Lieu de travail|Historique|Autre changement|rédigé par Claude|Claude s'en sert|Résumé du rapport/);
    assert.equal(await dlg.locator('.strat, .kit-version, .lieu-maps, select, .history, a[href*="google.com/maps"]').count(), 0);
    // the facts: location (with hybride when the posting says so), salary or « Salaire non publié », age
    assert.deepEqual(await dlg.locator('[data-sec=facts] .fact').allInnerTexts(), ['Paris', 'Salaire non publié', 'annonce de 9 jours']);
    assert.match(await dlg.locator('[data-sec=facts] .fact', { hasText: 'Salaire non publié' }).getAttribute('class'), /fact-warn/);
    // head: logo, role, company, score
    assert.equal(await dlg.locator('[data-sec=head] .logo').innerText(), 'AC');
    assert.equal(await dlg.locator('[data-sec=head] .fiche-role').innerText(), 'Product Manager');
    assert.equal(await dlg.locator('[data-sec=head] .fiche-co').innerText(), 'Acme');
    assert.equal(await dlg.locator('[data-sec=head] .pill-good').innerText(), '4,2');
    assert.equal(await dlg.getAttribute('aria-labelledby'), await dlg.locator('.fiche-role').getAttribute('id'));
    // top: Retour, « Voir l'annonce » (the report's link, new tab)
    const ann = dlg.locator('[data-sec=top] a.fiche-ann');
    assert.equal(await ann.innerText(), 'Voir l\'annonce');
    assert.equal(await ann.getAttribute('href'), 'https://jobs.acme.fr/offres/product-manager-42');
    assert.equal(await ann.getAttribute('target'), '_blank');
    // À savoir avant d'envoyer: the report's first strength and first gap, cleaned
    const know = dlg.locator('[data-sec=know]');
    assert.equal(await know.locator('.group-title').innerText(), 'À savoir avant d\'envoyer');
    assert.deepEqual(await know.locator('p').allInnerTexts(), ['Pour toi : five years leading product teams on B2B platforms', 'À vérifier : no direct experience with the French public sector']);
    // Contact: the recruiter, « Copier le message », « J'ai contacté » (woken)
    const contact = dlg.locator('[data-sec=contact]');
    assert.match(await contact.innerText(), /Alex Exemple/);
    assert.match(await contact.innerText(), /Talent Acquisition/);
    assert.equal(await contact.locator('a.row').getAttribute('href'), 'https://www.linkedin.com/in/alex-exemple');
    await contact.locator('[data-act=copy-msg]').click();
    await toast(p, 'Copié');
    assert.deepEqual(await copied(p), ['Merci de votre retour, voici mon dossier.']);
    await contact.locator('[data-act=contacted]').click();
    await contact.locator('.fiche-req', { hasText: 'Envoyée à Claude' }).waitFor();
    assert.deepEqual((await reqs(p)).map((r) => [r.type, r.ref]), [['contacte', 1]]);
    // Retour closes the sheet
    await dlg.locator('[data-sec=top] .fiche-back').click();
    await dlg.waitFor({ state: 'detached' });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }

  // hybride / télétravail, a contract already in the snapshot, the salary; hostile values as text
  const HOSTILE = '<img src=x onerror=alert(1)>';
  const q = await open({ docs: docsWith((d) => {
    patchApp(d, 1, { location: 'Lyon (hybride)', contract: 'CDI', salary: `45-50 k€ ${HOSTILE}` });
    patchApp(d, 2, { location: 'Télétravail complet' });
    patchDossier(d, 1, { source_choice: HOSTILE, contact: { ...appOf(d, 1).dossier.contact, name: HOSTILE, profile_url: 'javascript:alert(1)', search_url: 'https://evil.example/x' } });
  }) });
  try {
    const dlg = await sheet(q, 1);
    assert.deepEqual(await dlg.locator('[data-sec=facts] .fact').allInnerTexts(), ['Lyon, hybride', 'CDI', `45-50 k€ ${HOSTILE}`, 'annonce de 9 jours']);
    assert.equal(await dlg.locator('img:not(.thumb img)').count(), 0);
    assert.equal(await dlg.locator('[data-sec=contact] a').count(), 0, 'no link from a hostile contact');
    assert.match(await dlg.locator('[data-sec=form]').innerText(), /<img src=x/);
    await q.page.keyboard.press('Escape');
    const d2 = await sheet(q, 2);
    assert.equal(await d2.locator('[data-sec=facts] .fact').first().innerText(), 'télétravail');
    await q.page.waitForTimeout(50);
    assert.deepEqual(q.dialogs, []);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('pourquoi rewrite link writes why and wakes', async () => {
  const DRAFT = 'Une équipe qui construit des outils utiles. Un produit que j\'utilise déjà. Une culture du terrain.';
  const p = await open({ docs: docsWith((d) => patchDossier(d, 1, { why_draft: DRAFT, has_why: true })) });
  try {
    const dlg = await sheet(p, 1);
    const form = dlg.locator('[data-sec=form]');
    const why = form.locator('.form-row', { hasText: 'Pourquoi Acme ?' });
    assert.equal(await why.locator('.form-value').innerText(), '3 phrases');
    await why.click();
    await p.page.waitForFunction(() => window.__copied.length === 1);
    assert.deepEqual(await copied(p), [DRAFT]);
    const link = form.locator('[data-act=why-open]');
    assert.equal(await link.innerText(), 'Réécrire avec mes mots');
    await link.click();
    const area = form.getByLabel('Pourquoi Acme ?', { exact: true }).and(form.locator('textarea'));
    await area.fill('Je connais leurs clients.\nJe veux les servir.');
    await form.locator('form[data-key=why] [type=submit]').evaluate((b) => { b.click(); b.click(); });
    await form.locator('.fiche-req', { hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.text]), [['why', 1, 'Je connais leurs clients. Je veux les servir.']]);
    assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
    assert.doesNotMatch(await dlg.innerText(), /rédigé|Claude s'en sert/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no why yet: the row is a field to fill, which writes the why
  const q = await open();
  try {
    const dlg = await sheet(q, 1);
    const why = dlg.locator('[data-sec=form] .form-row[data-fill=why]');
    assert.equal(await why.locator('.form-value').innerText(), 'À remplir');
    assert.equal(await dlg.locator('[data-act=why-open]').count(), 0);
    await why.click();
    await dlg.locator('[data-sec=form] textarea').fill('Leur mission me parle.');
    await dlg.locator('form[data-key=why] [type=submit]').click();
    await dlg.locator('[data-sec=form] .fiche-req').waitFor();
    assert.deepEqual((await reqs(q)).map((r) => [r.type, r.text]), [['why', 'Leur mission me parle.']]);
  } finally { await q.close(); }
});

test('thumbnails open the page viewer with « Télécharger »; Escape goes back, then closes', async () => {
  const p = await open({ downloads: { mode: 'ok' } });
  try {
    const dlg = await sheet(p, 1);
    const thumbs = dlg.locator('[data-sec=dossier] .thumb');
    assert.equal(await dlg.locator('[data-sec=dossier] .group-title').innerText(), 'Ton dossier');
    assert.deepEqual(await thumbs.evaluateAll((l) => l.map((t) => [t.dataset.view, t.querySelector('img').getAttribute('src'), t.innerText.trim()])),
      [['cv', CV_PAGES[0], 'CV'], ['letter', LETTER_PAGES[0], 'Lettre']]);
    assert.equal(await p.page.locator('a[href*="_blob"], object, embed').count(), 0);
    await thumbs.first().click();
    const view = dlg.locator('.cv-view[data-view=cv]');
    await view.waitFor();
    assert.deepEqual(await view.locator('img').evaluateAll((l) => l.map((i) => i.getAttribute('src'))), CV_PAGES);
    assert.equal(await dlg.locator('.fiche-main').isVisible(), false);
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('cv-back')), true);
    const dl = view.locator('[data-act=download]');
    await dl.waitFor();
    assert.equal(await dl.innerText(), 'Télécharger');
    await dl.click();
    await p.page.waitForFunction(() => window.__downloads.length === 1);
    assert.equal((await p.page.evaluate(() => window.__downloads))[0].filename, 'CV-Acme.pdf');
    await p.page.keyboard.press('Escape');
    await view.waitFor({ state: 'hidden' });
    assert.equal(await p.page.evaluate(() => document.activeElement?.dataset.view), 'cv');
    await thumbs.nth(1).click();
    await dlg.locator('.cv-view[data-view=letter] [data-act=download]').click();
    await p.page.waitForFunction(() => window.__downloads.length === 2);
    assert.equal((await p.page.evaluate(() => window.__downloads))[1].filename, 'Lettre-Acme.pdf');
    await dlg.locator('.cv-view[data-view=letter] .cv-back').click();
    await p.page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // hostile pages are never an image source; no download where the host cannot save files
  const q = await open({ docs: docsWith((d) => patchApp(d, 1, { cv_pages: ['javascript:alert(1)', 'https://evil.example/p.png', '/_blob/../x', CV_PAGES[1]] })) });
  try {
    const dlg = await sheet(q, 1);
    assert.deepEqual(await dlg.locator('[data-sec=dossier] .thumb img').evaluateAll((l) => l.map((i) => i.getAttribute('src'))), [CV_PAGES[1]]);
    await dlg.locator('[data-sec=dossier] .thumb').first().click();
    await dlg.locator('.cv-view').waitFor();
    await q.page.waitForTimeout(50);
    assert.equal(await dlg.locator('[data-act=download]').count(), 0);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('viewer: a stale CV says so; a page that fails to load becomes a message, not a broken image', async () => {
  const p = await open({ docs: docsWith((d) => patchApp(d, 1, { cv_stale: true })), device: { width: 360, height: 800 } });
  try {
    await p.context.route(/\/_blob\//, (route) => (new URL(route.request().url()).pathname === CV_PAGES[1]
      ? route.fulfill({ status: 404, body: 'not found' }) : route.fulfill({ status: 200, contentType: 'image/png', body: PNG })));
    const dlg = await sheet(p, 1);
    await dlg.locator('.thumb[data-view=cv]').click();
    const view = dlg.locator('.cv-view[data-view=cv]');
    assert.equal(await view.locator('.cv-stale').innerText(), 'Ce CV a été modifié depuis.');
    await view.locator('.cv-page').nth(1).scrollIntoViewIfNeeded();
    await p.page.waitForFunction(() => document.querySelectorAll('.cv-view .cv-missing').length === 1);
    assert.equal(await view.locator('.cv-missing').innerText(), 'Page indisponible.');
    assert.equal(await view.locator('.cv-page').count(), 2, 'the page keeps its place in the stack');
    const r = await p.page.evaluate(overflow, '#app-detail');
    assert.deepEqual(r.bad, []);
    assert.deepEqual(p.errors.filter((e) => !/Failed to load resource/.test(e)), []);
  } finally { await p.close(); }
});

test('desktop panel mount', async () => {
  const p = await open({ device: DESKTOP });
  try {
    const pane = p.page.locator('#offres-pane');
    assert.match(await pane.innerText(), /Choisis une offre/);
    await p.page.locator('#offres-list [data-open="1"]').click();
    await pane.locator('.fiche[data-num="1"] [data-sec=head]').waitFor();
    assert.equal(await p.page.evaluate(() => CapFiche.shown()), 1);
    assert.equal(await p.page.locator('.dlg[role=dialog]').count(), 0);
    assert.deepEqual(await secs(pane), ['top', 'head', 'facts', 'actions', 'dossier', 'form', 'know', 'contact']);
    assert.equal(await pane.locator('.fiche-back').count(), 0, 'no Retour in the pane');
    assert.equal(await pane.locator('a.fiche-ann').innerText(), 'Voir l\'annonce');
    assert.equal(await pane.locator('[role=region]').getAttribute('aria-labelledby'), await pane.locator('.fiche-role').getAttribute('id'));
    // a retouche being typed survives a repaint caused by new data
    await pane.locator('[data-act=retouche]').click();
    await pane.getByLabel('Ce qu\'il faut retoucher').fill('à garder');
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await settle(p);
    assert.equal(await pane.getByLabel('Ce qu\'il faut retoucher').inputValue(), 'à garder');
    await pane.locator('[data-sec=actions] [data-act=retouche-cancel]').click();
    // the viewer opens in the pane; Escape goes back to the sheet, at the same scroll position, focus on the thumbnail
    await pane.evaluate((e) => { e.scrollTop = 200; });
    const before = await pane.evaluate((e) => e.scrollTop);
    await pane.locator('.thumb[data-view=cv]').click();
    await pane.locator('.cv-view[data-view=cv]').waitFor();
    assert.equal(await pane.evaluate((e) => e.scrollTop), 0);
    await shot(p, 'fiche-1280-viewer');
    await p.page.keyboard.press('Escape');
    await pane.locator('.cv-view').waitFor({ state: 'hidden' });
    assert.equal(await pane.evaluate((e) => e.scrollTop), before);
    assert.equal(await p.page.evaluate(() => document.activeElement?.dataset.view), 'cv');
    // another row replaces it; a sheet opened elsewhere (CapApp.openApp) empties the pane
    await p.page.locator('#offres-list [data-open="1"]').evaluate(() => {});
    await p.page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
    await pane.evaluate((e) => { e.scrollTop = 0; });
    await settle(p);
    await shot(p, 'fiche-1280-split');
    await p.page.evaluate(() => CapApp.openApp(2));
    await p.page.locator('#app-detail .fiche[data-num="2"]').waitFor();
    assert.equal(await pane.locator('.fiche').count(), 0);
    assert.equal(await p.page.evaluate(() => CapFiche.shown()), null);
    const sw = await p.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(sw <= 0, `overflow ${sw}`);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('mount(el, emptyText): its own empty text, idempotent for one element, the pane left behind is emptied', async () => {
  const p = await open({ device: { width: 1280, height: 800 }, hash: 'aujourdhui' });
  try {
    const r = await p.page.evaluate(() => {
      const mk = () => { const e = document.createElement('aside'); document.body.appendChild(e); return e; };
      const a = mk(), b = mk();
      CapFiche.mount(a, 'Choisis un truc.');
      const first = a.textContent;
      a.innerHTML = '<p>kept</p>';
      CapFiche.mount(a, 'Autre texte'); // same element: nothing changes
      const same = a.innerHTML;
      CapFiche.show(2);
      const sheetIn = !!a.querySelector('#app-pane');
      CapFiche.mount(b);
      return { first, same, sheetIn, aAfter: a.innerHTML, bText: b.textContent, shown: CapFiche.shown(), ids: document.querySelectorAll('#app-pane').length };
    });
    assert.equal(r.first, 'Choisis un truc.');
    assert.equal(r.same, '<p>kept</p>');
    assert.equal(r.sheetIn, true, 'show puts the sheet in the mounted pane');
    assert.equal(r.aAfter, '');
    assert.equal(r.bText, 'Choisis une offre dans la liste.');
    assert.equal(r.shown, null);
    assert.equal(r.ids, 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an open sheet shows no candidate name, email, phone or LinkedIn', async () => {
  const kit = Object.fromEntries(meta(DOCS).kit.map((k) => [k.key, k.value]));
  const secrets = [kit.first_name, kit.last_name, kit.email, kit.phone, kit.phone_intl, kit.linkedin, 'linkedin.com/in/camille-test'];
  assert.ok(secrets.every((s) => typeof s === 'string' && s.length > 3), 'the fixture carries them');
  const nums = appsPart(DOCS).items.map((a) => a.num);
  const p = await open();
  try {
    for (const n of nums) {
      const dlg = await sheet(p, n);
      const text = await dlg.innerText();
      for (const s of secrets) assert.ok(!text.includes(s), `sheet ${n} shows « ${s} »`);
      await p.page.keyboard.press('Escape');
      await dlg.waitFor({ state: 'detached' });
    }
  } finally { await p.close(); }
  const q = await open({ device: DESKTOP });
  try {
    await q.page.locator('#offres-list [data-open="1"]').click();
    await q.page.locator('#offres-pane .fiche').waitFor();
    const text = await q.page.evaluate(() => document.body.innerText);
    for (const s of secrets) assert.ok(!text.includes(s), `pane shows « ${s} »`);
  } finally { await q.close(); }
});

for (const width of [360, 390]) {
  test(`sheet at ${width}px: full screen, long names ellipsized, no overflow, every control at least 44px tall`, async () => {
    const LONG = 'Entreprise au nom vraiment très long pour un téléphone, filiale régionale Exemple';
    const ROLE = 'Responsable du développement commercial grands comptes et partenariats stratégiques Europe';
    const docs = docsWith((d) => patchApp(d, 1, { company: LONG, role: ROLE, salary: 'De 45 000 à 52 000 € brut annuel selon expérience, variable en plus' }));
    const p = await open({ docs, device: { width, height: 844 } });
    try {
      const dlg = await sheet(p, 1);
      const panel = await dlg.locator('.dlg-panel').boundingBox();
      assert.ok(panel.height >= 844 - 1 && panel.width >= width - 1, `full screen ${panel.width}x${panel.height}`);
      const co = dlg.locator('.fiche-co');
      assert.equal(await co.evaluate((e) => getComputedStyle(e).textOverflow), 'ellipsis');
      assert.ok(await co.evaluate((e) => e.scrollWidth > e.clientWidth), 'cut');
      for (const step of ['closed', 'retouche', 'fill']) {
        if (step === 'retouche') await act(dlg, 'retouche').click();
        if (step === 'fill') await dlg.locator('.form-row[data-fill=mobility]').click();
        const r = await p.page.evaluate(overflow, '#app-detail');
        assert.ok(r.sw <= r.W, `${step}: scrollWidth ${r.sw} > ${r.W}`);
        assert.deepEqual(r.bad, [], step);
        assert.deepEqual(await p.page.evaluate(tooSmall, '#app-detail'), [], step);
      }
      for (const n of [2]) {
        await p.page.keyboard.press('Escape');
        const d = await sheet(p, n);
        await act(d, 'relance').click();
        assert.deepEqual(await p.page.evaluate(tooSmall, '#app-detail'), [], `sheet ${n}`);
        assert.deepEqual((await p.page.evaluate(overflow, '#app-detail')).bad, [], `sheet ${n}`);
      }
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('CapFiche.refresh updates the open sheet: a request delivered by the listener, then the new snapshot', async () => {
  const p = await open({ docs: noDossierDocs() });
  try {
    const dlg = await sheet(p, 1);
    await act(dlg, 'prepare').waitFor();
    // a preparer request written by another device arrives
    await p.page.evaluate(async () => { const db = await claude.use('db'); await db.collection('requests').doc('ext1').set({ type: 'preparer', ref: 1, created_at: '2026-11-27T08:59:00.000Z', state: 'pending' }); });
    await line(dlg).filter({ hasText: 'Demandé' }).waitFor(); // its wake is not known on this page
    assert.equal(await act(dlg, 'prepare').count(), 0);
    // the dossier is prepared and synced: Valider / Retoucher, the thumbnails
    await p.page.evaluate(async (d) => {
      const db = await claude.use('db');
      await db.collection('requests').doc('ext1').set({ type: 'preparer', ref: 1, created_at: '2026-11-27T08:59:00.000Z', state: 'applied', applied_at: '2026-11-27T09:00:00.000Z' });
      // a new generation: every part, then the meta
      const gen = '2026-11-27T09:01:00.000Z';
      const m = structuredClone(window.__fake.db.docs['snapshot/meta']);
      for (const path of m.parts) {
        const part = structuredClone(window.__fake.db.docs[path]);
        part.generation = gen;
        if (path.startsWith('snapshot/apps-')) Object.assign(part.items.find((a) => a.num === 1), d);
        await db.doc(path).set(part);
      }
      await db.doc('snapshot/meta').set({ ...m, generation: gen });
    }, { dossier: appOf(DOCS, 1).dossier, cv_pages: CV_PAGES });
    await act(dlg, 'validate').waitFor();
    await dlg.locator('[data-sec=dossier] .thumb').first().waitFor();
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// WCAG relative-luminance contrast of two rgb() colours; a transparent background is the nearest painted ancestor's.
function lum(c) {
  const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = ([a, b]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
test('sheet text keeps 4.5:1 in light and dark', async () => {
  for (const theme of ['light', 'dark']) {
    const docs = docsWith((d) => patchDossier(d, 1, { validated_at: '2026-11-26T09:00:00.000Z' }));
    docs['requests/x1'] = { type: 'contacte', ref: 1, created_at: '2026-11-27T08:00:00.000Z', state: 'rejected', reason: 'no contact for this dossier', applied_at: '2026-11-27T08:30:00.000Z' };
    const p = await open({ docs, theme });
    try {
      const dlg = await sheet(p, 1);
      await dlg.locator('.fiche-req.is-refused').waitFor();
      const pairs = await p.page.evaluate(() => {
        const bg = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/rgba\(\d+, \d+, \d+, 0\)|transparent/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
        const out = {};
        for (const sel of ['.fiche-co', '.fiche-ann', '.fiche-back', '.fact', '.fact-warn', '.fiche-head .pill', '[data-act=unvalidate]', '.form-label', '.form-value',
          '.form-value.is-empty', '.group-title', '.know-good', '.know-gap', '.fiche-know p', '.contact-acts .btn-soft', '.fiche-req.is-refused', '.thumb-label']) {
          const el = document.querySelector(`#app-detail ${sel}`);
          if (el) out[sel] = [getComputedStyle(el).color, bg(el)];
        }
        return out;
      });
      assert.ok(Object.keys(pairs).length >= 16, Object.keys(pairs).join(' '));
      for (const [sel, pair] of Object.entries(pairs)) assert.ok(ratio(pair) >= 4.5, `${theme} ${sel}: ${ratio(pair).toFixed(2)} (${pair})`);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('« Mettre à jour » a sent application: « Refus » writes one status request and wakes once', async () => {
  const p = await open();
  try {
    const dlg = await sheet(p, 3);
    const open1 = act(dlg, 'maj');
    assert.equal(await open1.getAttribute('aria-expanded'), 'false');
    const list = dlg.locator('#app-detail-maj');
    assert.equal(await list.isVisible(), false);
    await open1.click();
    assert.equal(await act(dlg, 'maj').getAttribute('aria-expanded'), 'true');
    assert.equal(await act(dlg, 'maj').getAttribute('aria-controls'), 'app-detail-maj');
    assert.deepEqual(await list.locator('button').allInnerTexts(), ['Entretien', 'Refus', 'Offre', 'Abandon']);
    const small = await p.page.evaluate(tooSmall, '#app-detail [data-sec=actions]');
    assert.deepEqual(small, []);
    await shot(p, 'fiche-390-maj');
    await list.getByRole('button', { name: 'Refus' }).dblclick();
    await line(dlg).filter({ hasText: 'Envoyée à Claude' }).waitFor();
    const rs = await reqs(p);
    assert.deepEqual(rs.map((r) => [r.type, r.ref, r.from_status, r.to_status]), [['status', 3, 'Applied', 'Rejected']]);
    assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
    assert.equal(await dlg.locator('[data-sec=actions] .fiche-status .pill').last().innerText(), 'Refusée');
    assert.equal(await act(dlg, 'maj').count(), 0, 'no second update while this one is on its way');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // an Interview row is not offered « Entretien »; a closed row (Rejected) has no « Mettre à jour »
  const q = await open();
  try {
    const d6 = await sheet(q, 6);
    await act(d6, 'maj').click();
    assert.deepEqual(await d6.locator('#app-detail-maj button').allInnerTexts(), ['Refus', 'Offre', 'Abandon']);
    await q.page.keyboard.press('Escape');
    const d7 = await sheet(q, 7);
    assert.equal(await act(d7, 'maj').count(), 0);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('a why applied after the snapshot keeps showing its text until the snapshot carries it', async () => {
  const DRAFT = 'Une équipe qui construit des outils utiles. Un produit que j\'utilise déjà.';
  const docs = docsWith((d) => patchDossier(d, 1, { why_draft: DRAFT, has_why: true }));
  docs['requests/w1'] = { type: 'why', ref: 1, text: 'Leur mission me parle.', created_at: '2026-11-27T08:50:00.000Z', state: 'applied', applied_at: '2026-11-27T09:10:00.000Z' };
  const p = await open({ docs });
  try {
    const dlg = await sheet(p, 1);
    const why = dlg.locator('[data-sec=form] .form-row', { hasText: 'Pourquoi Acme ?' });
    assert.equal(await why.locator('.form-value').innerText(), 'Leur mission me parle.');
    // the state entries are never changed by the sheet
    assert.equal(await p.page.evaluate(() => CapData.getState().pending.find((r) => r.id === 'w1').text), 'Leur mission me parle.');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // applied before the snapshot was made: the snapshot's own value
  docs['requests/w1'].applied_at = '2026-11-27T08:55:00.000Z';
  const q = await open({ docs });
  try {
    const dlg = await sheet(q, 1);
    assert.equal(await dlg.locator('[data-sec=form] .form-row', { hasText: 'Pourquoi Acme ?' }).locator('.form-value').innerText(), '2 phrases');
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('a request asked before this page load: « Demandé », or the routine line when Claude cannot be woken', async () => {
  for (const [comments, want] of [[undefined, 'Demandé'], [{ can: 'no_session' }, 'Ce sera fait à la routine de demain matin']]) {
    const docs = noDossierDocs();
    docs['requests/x1'] = { type: 'preparer', ref: 1, created_at: '2026-11-27T08:00:00.000Z', state: 'pending' };
    const p = await open({ docs, comments });
    try {
      const dlg = await sheet(p, 1);
      await line(dlg).filter({ hasText: want }).waitFor();
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});
