// Candidatures (Task 11 of the refonte): four figures (envoyées, entretien, refus, à relancer), the groups « À relancer »
// (date, age, « Relancer » → the text, « Copier », « J'ai relancé » through CapWake), « En cours » (newest first, status
// pill), « Terminées » folded, a row opens the sheet (dialog on a phone, the pane from 900px). All data is fictitious.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, EMAILS, EVENTS, NOW } from './fixtures.mjs';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const SHOTS = process.env.CAP_SHOTS || null;

let server, browser, DOCS;
before(async () => { DOCS = fixtureDocs(); server = await startServer(); browser = await launchBrowser(); if (SHOTS) mkdirSync(SHOTS, { recursive: true }); });
after(async () => { await browser?.close(); await server?.close(); });

const appsPart = (docs) => docs[Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'))];
// The fixture: 2 Applied (follow-up due), 3 and 4 Applied, 5 Responded (due), 6 Interview (due), 7 Rejected, 1 Evaluated, 8 SKIP.
// Plus 9 Offer, 10 Discarded, 11 Hired.
function candDocs() {
  const docs = structuredClone(DOCS);
  appsPart(docs).items.push(
    { num: 9, company: 'Juliet Exemple', role: 'Commerciale', status: 'Offer', applied_on: '2026-11-20', last_change: '2026-11-26' },
    { num: 10, company: 'Lima Exemple', role: 'Analyste', status: 'Discarded', applied_on: '2026-10-02' },
    { num: 11, company: 'Mike Exemple', role: 'Chef de projet', status: 'Hired', applied_on: '2026-09-15' },
  );
  return docs;
}
async function open({ docs = candDocs(), device = PHONE, comments, hash = 'candidatures', ...rest } = {}) {
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS }, ...(comments ? { comments } : {}) };
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, device, fake, hash, init: CLIPBOARD, ...rest });
  // the sheet shows the first page of the CV (/_blob/<id>): served as a 1x1 PNG
  await p.context.route(/\/_blob\//, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(PNG_1PX, 'base64') }));
  p.page.setDefaultTimeout(5000);
  await p.page.waitForFunction((h) => document.querySelector(`#screen-${h} .screen-body`)?.dataset.view === h, hash);
  return p;
}
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const CLIPBOARD = () => {
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } });
};
const B = '#screen-candidatures .screen-body';
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 80)));
const shot = async (p, name) => { if (SHOTS) await p.page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };
const reqs = (p) => p.page.evaluate(() => Object.entries(window.__fake.db.docs).filter(([k]) => k.startsWith('requests/')).map(([k, v]) => ({ id: k.slice(9), ...v })));
const sent = (p) => p.page.evaluate(() => window.__sent);
const copied = (p) => p.page.evaluate(() => window.__copied);
const toast = (p, text) => p.page.waitForFunction((t) => [...document.querySelectorAll('#toasts .toast')].some((x) => x.textContent === t), text);
const texts = (loc) => loc.evaluateAll((l) => l.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
const nums = (p, sel) => p.page.locator(`${sel} [data-open]`).evaluateAll((l) => l.map((e) => Number(e.dataset.open)));

test('figures count statuses', async () => {
  const p = await open();
  try {
    // envoyées: every row of the screen (CapUI.suivi): Applied and after, Rejected, and 10 (Discarded after it was
    // sent); Evaluated and SKIP not; entretien; refus; à relancer
    assert.deepEqual(await texts(p.page.locator(`${B} .fig`)), ['9 envoyées', '1 entretien', '1 refus', '3 à relancer']);
    // groups: À relancer (the three follow-ups), En cours (newest first, the others), Terminées folded
    assert.deepEqual(await texts(p.page.locator(`${B} .group-title, ${B} summary`)), ['À relancer', 'En cours', 'Terminées 3']);
    assert.deepEqual(await nums(p, '#cand-relancer'), [5, 2, 6]);
    assert.deepEqual(await nums(p, '#cand-encours'), [4, 3, 9]);
    // a row: company, « Envoyée le … » and the age in days, « Relancer »
    const r2 = p.page.locator(`${B} #cand-relancer [data-open="2"]`);
    assert.equal(await r2.locator('.row-title').innerText(), 'Borealis');
    assert.equal(await r2.locator('.row-sub').innerText(), 'Envoyée le 10 nov., il y a 17 jours');
    assert.deepEqual(await texts(p.page.locator(`${B} li[data-num="2"] [data-act]`)), ['Relancer']);
    // En cours: the status pill
    assert.equal(await p.page.locator(`${B} #cand-encours [data-open="9"] .pill`).innerText(), 'Offre');
    assert.equal(await p.page.locator(`${B} #cand-encours [data-open="4"] .pill`).innerText(), 'Envoyée');
    assert.equal(await p.page.locator(`${B} #cand-encours [data-open="4"] .row-sub`).innerText(), 'Envoyée le 25 nov.');
    await shot(p, 'cand-390');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('relance flow copies text then writes relance', async () => {
  const p = await open();
  try {
    const li = p.page.locator(`${B} li[data-num="2"]`);
    assert.equal(await li.locator('.relance-box').count(), 0, 'the text shows only after « Relancer »');
    await li.locator('[data-act=relance]').click();
    const box = li.locator('.relance-box');
    await box.waitFor();
    assert.match(await box.innerText(), /Je me permets de revenir vers vous/);
    assert.deepEqual(await texts(box.locator('button')), ['Copier', 'J\'ai relancé']);
    await shot(p, 'cand-390-relance');
    await box.locator('[data-act=relance-copy]').click();
    await toast(p, 'Copié');
    assert.match((await copied(p))[0], /^Bonjour,\n\nJe me permets/);
    assert.deepEqual(await reqs(p), [], 'copying writes nothing');
    // a double tap: two real clicks, one request and one wake
    await box.locator('[data-act=relanced]').dblclick();
    await li.locator('.acts-done').filter({ hasText: 'Envoyée à Claude' }).waitFor();
    assert.deepEqual((await reqs(p)).map((r) => [r.type, r.ref]), [['relance', 2]]);
    assert.equal((await sent(p)).length, 1);
    assert.equal(await li.locator('.relance-box').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('relance falls back to the morning routine without a wake', async () => {
  const p = await open({ comments: { can: 'no_session' } });
  try {
    const li = p.page.locator(`${B} li[data-num="5"]`);
    await li.locator('[data-act=relance]').click();
    // no text for this one: only « J'ai relancé »
    assert.deepEqual(await texts(li.locator('.relance-box button')), ['J\'ai relancé']);
    await li.locator('[data-act=relanced]').click();
    await li.locator('.acts-done').filter({ hasText: 'Ce sera fait à la routine de demain matin' }).waitFor();
    assert.deepEqual((await reqs(p)).map((r) => [r.type, r.ref]), [['relance', 5]]);
    assert.deepEqual(await sent(p), []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('terminees folded', async () => {
  const p = await open();
  try {
    const d = p.page.locator(`${B} details#cand-terminees`);
    assert.equal(await d.evaluate((e) => e.open), false);
    assert.equal(await d.locator('summary').innerText().then((s) => s.replace(/\s+/g, ' ')), 'Terminées 3');
    await d.locator('summary').click();
    assert.equal(await d.evaluate((e) => e.open), true);
    assert.deepEqual(await nums(p, '#cand-terminees'), [7, 10, 11]);
    assert.equal(await d.locator('[data-open="7"] .pill').innerText(), 'Refusée');
    assert.equal(await d.locator('[data-open="11"] .pill').innerText(), 'Embauche');
    // it stays open after new data
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await settle(p);
    assert.equal(await d.evaluate((e) => e.open), true);
    const small = await d.locator('summary').boundingBox();
    assert.ok(small.height >= 44);
    await shot(p, 'cand-390-terminees');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('row opens the sheet', async () => {
  const p = await open();
  try {
    await p.page.locator(`${B} [data-open="3"]`).click();
    await p.page.locator('#app-detail[role=dialog] .fiche[data-num="3"]').waitFor();
    assert.equal(await p.page.locator('#cand-pane').isVisible(), false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('split view at 1280px', async () => {
  const p = await open({ device: DESKTOP });
  try {
    const list = p.page.locator('#cand-main');
    const pane = p.page.locator('#cand-pane');
    assert.ok(await pane.isVisible());
    const [l, r] = [await list.boundingBox(), await pane.boundingBox()];
    assert.ok(r.x >= l.x + l.width - 1, 'pane after the list');
    assert.match(await pane.innerText(), /Choisis une candidature/);
    await p.page.locator(`${B} [data-open="3"]`).click();
    await pane.locator('[data-sec=head]').waitFor();
    assert.match(await pane.locator('.fiche-co').innerText(), /Cobalt SAS/);
    assert.equal(await p.page.locator('.dlg[role=dialog]').count(), 0);
    assert.equal(await p.page.locator(`${B} [data-open="3"]`).getAttribute('aria-current'), 'true');
    // the relance flow keeps its place after a repaint
    await p.page.locator(`${B} li[data-num="2"] [data-act=relance]`).click();
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await settle(p);
    assert.equal(await p.page.locator(`${B} li[data-num="2"] .relance-box`).count(), 1);
    // the pane still works for Offres after a visit here
    await p.page.evaluate(() => { location.hash = 'offres'; });
    await p.page.locator('#offres-pane').waitFor();
    await p.page.locator('#screen-offres [data-open="1"]').click();
    await p.page.locator('#offres-pane [data-sec=head]').waitFor();
    await p.page.evaluate(() => { location.hash = 'candidatures'; });
    await p.page.locator(`${B} [data-open="4"]`).click();
    await p.page.locator('#cand-pane [data-sec=head]').waitFor();
    assert.match(await p.page.locator('#cand-pane .fiche-co').innerText(), /Delta Labs/);
    const sw = await p.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(sw <= 0, `overflow ${sw}`);
    await p.page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
    await shot(p, 'cand-1280');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres, Candidatures, Offres: one pane at a time, no stale sheet or duplicate id', async () => {
  const p = await open({ device: DESKTOP, hash: 'offres' });
  try {
    await p.page.locator('#screen-offres [data-open="1"]').click();
    await p.page.locator('#offres-pane #app-pane [data-sec=head]').waitFor();
    await p.page.evaluate(() => { location.hash = 'candidatures'; });
    await p.page.locator('#cand-pane').waitFor();
    await p.page.waitForFunction(() => document.querySelector('#screen-candidatures .screen-body')?.dataset.view === 'candidatures');
    assert.equal(await p.page.locator('#offres-pane').evaluate((e) => e.innerHTML), '', 'the pane left behind is emptied');
    assert.match(await p.page.locator('#cand-pane').innerText(), /Choisis une candidature/);
    await p.page.locator(`${B} [data-open="3"]`).click();
    await p.page.locator('#cand-pane #app-pane [data-sec=head]').waitFor();
    assert.equal(await p.page.locator('#app-pane').count(), 1);
    assert.equal(await p.page.locator('#app-pane-title').count(), 1);
    const named = await p.page.evaluate(() => { const r = document.querySelector('#app-pane'); return document.getElementById(r.getAttribute('aria-labelledby')).textContent; });
    assert.match(named, /Engineering Manager/); // the title of this sheet, not of the one Offres showed
    // back to Offres: it takes the pane again, with its own empty text, and no duplicate id
    await p.page.evaluate(() => { location.hash = 'offres'; });
    await p.page.waitForFunction(() => /Choisis une offre/.test(document.querySelector('#offres-pane')?.textContent || ''));
    assert.equal(await p.page.locator('#cand-pane').evaluate((e) => e.innerHTML), '');
    assert.equal(await p.page.locator('#app-pane').count(), 0);
    await p.page.locator('#screen-offres [data-open="1"]').click();
    await p.page.locator('#offres-pane #app-pane [data-sec=head]').waitFor();
    assert.equal(await p.page.locator('#app-pane').count(), 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a repaint keeps the open sheet in the candidatures pane and what is typed in it', async () => {
  const p = await open({ device: DESKTOP });
  try {
    const pane = p.page.locator('#cand-pane');
    await p.page.locator(`${B} [data-open="4"]`).click();
    await pane.locator('[data-sec=head]').waitFor();
    await pane.locator('.form-row[data-fill=mobility]').click();
    await pane.getByLabel('Mobilité').fill('à garder');
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await settle(p);
    assert.equal(await pane.getByLabel('Mobilité').inputValue(), 'à garder');
    assert.match(await pane.locator('.fiche-co').innerText(), /Delta Labs/);
    assert.equal(await p.page.locator(`${B} [data-open="4"]`).getAttribute('aria-current'), 'true');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('long names ellipsize and targets are 44px at 390px', async () => {
  const docs = candDocs();
  appsPart(docs).items.push({ num: 12, company: 'Entreprise Internationale de Conseil en Organisation et Systèmes d\'Information Exemple', role: 'Responsable', status: 'Applied', applied_on: '2026-11-26' });
  const p = await open({ docs });
  try {
    const sw = await p.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(sw <= 0, `overflow ${sw}`);
    const small = await p.page.evaluate((b) => [...document.querySelectorAll(`${b} :is(button, a[href], summary)`)]
      .filter((e) => e.getClientRects().length).map((e) => [e.textContent.trim().slice(0, 20), e.getBoundingClientRect().height]).filter(([, h]) => h < 43.5), B);
    assert.deepEqual(small, []);
    const t = p.page.locator(`${B} [data-open="12"] .row-title`);
    assert.ok(await t.evaluate((e) => e.scrollWidth > e.clientWidth), 'cut with an ellipsis');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no follow-up due: no empty group, every sent row in En cours', async () => {
  const docs = candDocs();
  docs['snapshot/meta'].followups_due = [];
  const p = await open({ docs });
  try {
    assert.equal(await p.page.locator(`${B} #cand-relancer`).count(), 0);
    assert.deepEqual(await nums(p, '#cand-encours'), [4, 3, 6, 9, 2, 5]);
    assert.deepEqual(await texts(p.page.locator(`${B} .fig`)), ['9 envoyées', '1 entretien', '1 refus', '0 à relancer']);
  } finally { await p.close(); }
});

test('a Discarded row never sent is not in Candidatures; a sent one is in Terminées', async () => {
  const docs = candDocs();
  appsPart(docs).items.push({ num: 13, company: 'November Exemple', role: 'Analyste', status: 'Discarded', applied_on: null, last_change: '2026-11-26' });
  const p = await open({ docs });
  try {
    await p.page.locator(`${B} details#cand-terminees summary`).click();
    assert.deepEqual(await nums(p, '#cand-terminees'), [7, 10, 11]);
    assert.equal(await p.page.locator(`${B} [data-open="13"]`).count(), 0);
    assert.equal((await texts(p.page.locator(`${B} .fig`)))[0], '9 envoyées');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a Speculative row is in En cours, and both screens give the same figures', async () => {
  const docs = candDocs();
  appsPart(docs).items.push({ num: 14, company: 'Oscar Exemple', role: 'Directrice des opérations', status: 'Speculative', applied_on: '2026-11-26' });
  const p = await open({ docs });
  try {
    assert.deepEqual(await nums(p, '#cand-encours'), [14, 4, 3, 9]);
    assert.equal(await p.page.locator(`${B} #cand-encours [data-open="14"] .pill`).innerText(), 'Spontanée');
    const figs = await texts(p.page.locator(`${B} .fig`));
    assert.deepEqual(figs, ['10 envoyées', '1 entretien', '1 refus', '3 à relancer']);
    // Aujourd'hui: « candidatures envoyées » and « relances à faire » are the same counts
    await p.page.evaluate(() => { location.hash = 'aujourdhui'; });
    await p.page.locator('#figures').waitFor();
    assert.deepEqual(await texts(p.page.locator('#figures .fig')), ['10 candidatures envoyées', '3 relances à faire']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('relances à faire counts the rows Candidatures shows, not every follow-up of the snapshot', async () => {
  const docs = candDocs();
  // a follow-up left in the snapshot for a row that is no longer waiting (Offer) and for a row that is not there
  docs['snapshot/meta'].followups_due = [...docs['snapshot/meta'].followups_due, { num: 9, due: '2026-11-25' }, { num: 99, due: '2026-11-25' }];
  const p = await open({ docs });
  try {
    assert.equal((await texts(p.page.locator(`${B} .fig`)))[3], '3 à relancer');
    assert.deepEqual(await nums(p, '#cand-relancer'), [5, 2, 6]);
    await p.page.evaluate(() => { location.hash = 'aujourdhui'; });
    await p.page.locator('#figures').waitFor();
    assert.equal((await texts(p.page.locator('#figures .fig')))[1], '3 relances à faire');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a relance asked before this page load reads « Demandé », or the routine line when Claude cannot be woken', async () => {
  const docs = candDocs();
  docs['requests/r-old'] = { type: 'relance', ref: 2, created_at: '2026-11-27T08:00:00.000Z', state: 'pending' };
  for (const [comments, want] of [[undefined, 'Demandé'], [{ can: 'no_session' }, 'Ce sera fait à la routine de demain matin']]) {
    const p = await open({ docs, comments });
    try {
      await p.page.locator(`${B} li[data-num="2"] .acts-done`).filter({ hasText: want }).waitFor();
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});
