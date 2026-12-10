// Offres (Task 9 of the refonte): the paste field (« Coller le lien d'une offre », « Analyser »), the analyses in
// progress (snapshot.analyses and the pending `analyser` requests, matched by URL), the segments À décider / À vérifier /
// Écartées with their counts, the sort chips, « Nouvelles depuis hier » then « Toutes », the actions of the folded
// segments (Garder, Écarter, Remettre) through CapWake, and the split view (list and sheet) from 900px.
// All data is fictitious.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, EMAILS, EVENTS, NOW } from './fixtures.mjs';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const SHOTS = process.env.CAP_SHOTS || null; // a directory: screenshots are written there

let server, browser, DOCS;
before(async () => { DOCS = fixtureDocs(); server = await startServer(); browser = await launchBrowser(); if (SHOTS) mkdirSync(SHOTS, { recursive: true }); });
after(async () => { await browser?.close(); await server?.close(); });

const meta = (docs) => docs['snapshot/meta'];
const appsPart = (docs) => docs[Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'))];
const patchApp = (docs, num, patch) => { Object.assign(appsPart(docs).items.find((a) => a.num === num), patch); return docs; };
// A part of the same generation, listed in the meta.
function withPart(docs, kind, items) {
  const path = `snapshot/${kind}-g${meta(docs).generation.replace(/\D/g, '')}-0`;
  docs[path] = { generation: meta(docs).generation, items };
  if (!meta(docs).parts.includes(path)) meta(docs).parts = [...meta(docs).parts, path];
  return docs;
}
const SORT_AT = '2026-11-26T06:10:00.000Z';
const kept = (at) => ({ verdict: 'garde', raison: null, par_candidat: false, at });
// The fixture (1 kept with a ready dossier, 2-7 sent or Rejected, 8 SKIP) plus: 21 and 23 new in the last 24 hours,
// 24 new since the visit stored before this page session (2026-11-25 08:00), 22 older; 10 and 15 to check; 9 and 12 set
// aside; 11 closed (offre fermée), 13 refused by the candidate; 14 Rejected.
function offresDocs({ visit = '2026-11-25T08:00:00.000Z' } = {}) {
  const docs = structuredClone(DOCS);
  docs['settings/visite'] = { at: visit };
  appsPart(docs).items.push(
    { num: 21, company: 'Kappa Conseil', role: 'Responsable produit', commune: 'Ville-Témoin', status: 'Evaluated', score: 4.6, tri: kept(SORT_AT), first_seen_at: '2026-11-27T06:00:00.000Z', date: '2026-11-27' },
    { num: 22, company: 'Lambda', role: 'Cheffe de projet', status: 'Evaluated', score: 3.1, tri: null, first_seen_at: '2026-11-18T06:00:00.000Z', date: '2026-11-18' },
    { num: 23, company: 'Mu Industrie', role: 'Product Owner', commune: 'Bourg-Exemple', status: 'Evaluated', score: 3.4, tri: null, first_seen_at: '2026-11-26T20:30:00.000Z', date: '2026-11-26' },
    { num: 24, company: 'Nu Services', role: 'Analyste', status: 'Evaluated', score: 4.0, tri: kept(SORT_AT), first_seen_at: '2026-11-25T12:00:00.000Z', date: '2026-11-25' },
    { num: 9, status: 'Evaluated', company: 'Juliet Exemple', role: 'Commerciale', score: 3.9, tri: { verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km', par_candidat: false, at: SORT_AT } },
    { num: 10, status: 'Evaluated', company: 'Lima Exemple', role: 'Chargée de clientèle', score: 3.7, commune: 'Bourg-Exemple', tri: { verdict: 'a_verifier', raison: 'Lieu à situer : Bourg-Exemple', par_candidat: false, at: SORT_AT } },
    { num: 11, status: 'Discarded', company: 'Mike Exemple', score: 3.2, offre_fermee: true },
    { num: 12, status: 'Evaluated', company: 'November Exemple', score: 4.1, tri: { verdict: 'ecarte', raison: null, par_candidat: true, at: SORT_AT } },
    { num: 13, status: 'Discarded', company: 'Oscar Exemple', score: 3.0, offre_fermee: false },
    { num: 14, status: 'Rejected', company: 'Papa Exemple', score: 3.3 },
    { num: 15, status: 'Evaluated', company: 'Quebec Exemple', role: 'Technico-commerciale', score: 3.5, tri: { verdict: 'a_verifier', raison: 'Poste de terrain : secteur à préciser', par_candidat: false, at: SORT_AT } },
  );
  return docs;
}
// Analyses: one waiting, one in progress, one waiting for the text, one refused, one done (not shown); and an item
// waiting for its text whose new request (with a trailing slash) is pending: one row « Analyse en cours ».
const ANALYSES = [
  { id: 'r-a1', url: 'https://jobs.exemple.test/offre/1', state: 'en_attente', num: null, raison: null, requested_at: '2026-11-27T07:00:00.000Z' },
  { id: 'r-a2', url: 'https://jobs.exemple.test/offre/2', state: 'en_cours', num: null, raison: null, requested_at: '2026-11-27T07:05:00.000Z' },
  { id: 'r-a3', url: 'https://emplois.exemple.test/annonce/3', state: 'texte_requis', num: null, raison: 'Annonce illisible', requested_at: '2026-11-27T06:50:00.000Z' },
  { id: 'r-a4', url: 'https://jobs.exemple.test/offre/4', state: 'refusee', num: null, raison: 'Offre fermée', requested_at: '2026-11-26T18:00:00.000Z' },
  { id: 'r-a5', url: 'https://jobs.exemple.test/offre/5', state: 'faite', num: 21, raison: null, requested_at: '2026-11-26T18:00:00.000Z' },
  { id: 'r-a8', url: 'https://jobs.exemple.test/offre/8', state: 'texte_requis', num: null, raison: 'Page de connexion', requested_at: '2026-11-26T19:00:00.000Z' },
];
function analysesDocs() {
  const docs = withPart(offresDocs(), 'analyses', structuredClone(ANALYSES));
  docs['requests/q6'] = { type: 'analyser', url: 'https://jobs.exemple.test/offre/6', created_at: '2026-11-27T08:40:00.000Z', state: 'pending' };
  docs['requests/q7'] = { type: 'analyser', url: 'https://jobs.exemple.test/offre/7', created_at: '2026-11-26T08:40:00.000Z', state: 'rejected', reason: 'already in tracker', applied_at: '2026-11-27T06:20:00.000Z' };
  docs['requests/q8'] = { type: 'analyser', url: 'https://jobs.exemple.test/offre/8/', text: 'Le texte', created_at: '2026-11-27T08:45:00.000Z', state: 'pending' };
  return docs;
}

async function open(opts = {}) {
  const { docs = offresDocs(), comments, device = PHONE, ...rest } = opts;
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS }, ...(comments ? { comments } : {}) };
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, device, fake, hash: 'offres', ...rest });
  // the sheet shows the first page of the CV (/_blob/<id>): served as a 1x1 PNG
  await p.context.route(/\/_blob\//, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(PNG_1PX, 'base64') }));
  p.page.setDefaultTimeout(5000);
  p.dialogs = [];
  p.page.on('dialog', (d) => { p.dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  await p.page.waitForFunction(() => document.querySelector('#screen-offres .screen-body')?.dataset.view === 'offres');
  return p;
}
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const B = '#screen-offres .screen-body';
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 80)));
const shot = async (p, name) => { if (SHOTS) await p.page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };
const reqs = (p) => p.page.evaluate(() => Object.entries(window.__fake.db.docs).filter(([k]) => k.startsWith('requests/')).map(([k, v]) => ({ id: k.slice(9), ...v })));
const sent = (p) => p.page.evaluate(() => window.__sent);
const texts = (loc) => loc.evaluateAll((l) => l.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
const seg = (p, id) => p.page.locator(`${B} [data-seg=offres-seg][data-id=${id}]`);
const sortChip = (p, id) => p.page.locator(`${B} [data-chips=offres-sort][data-id=${id}]`);
const rowNums = (p, sel) => p.page.locator(`${sel} [data-open]`).evaluateAll((l) => l.map((e) => Number(e.dataset.open)));
const actRow = (p, sel) => p.page.locator(`${B} li.row-acts${sel}`);

test('segments show counts', async () => {
  const p = await open();
  try {
    assert.deepEqual(await texts(p.page.locator(`${B} [data-seg=offres-seg]`)), ['À décider 5', 'À vérifier 2', 'Écartées 7']);
    assert.equal(await seg(p, 'decider').getAttribute('aria-pressed'), 'true');
    // the sort chips, « Meilleure note » first and chosen
    assert.deepEqual(await texts(p.page.locator(`${B} [data-chips=offres-sort]`)), ['Meilleure note', 'Plus récentes', 'Dossier prêt']);
    assert.equal(await sortChip(p, 'score').getAttribute('aria-pressed'), 'true');
    // « Nouvelles depuis hier » (the last 24 h, or since the visit stored before this session), then « Toutes »
    assert.deepEqual(await texts(p.page.locator('#offres-list .group-title')), ['Nouvelles depuis hier', 'Toutes']);
    assert.deepEqual(await rowNums(p, '#offres-new'), [21, 24, 23]);
    assert.deepEqual(await rowNums(p, '#offres-all'), [1, 22]);
    // a row: logo, role, « entreprise, ville » and a short state, the score pill (green from 4.0 up)
    const r1 = p.page.locator(`${B} [data-open="1"]`);
    assert.equal(await r1.locator('.row-title').innerText(), 'Product Manager');
    assert.equal(await r1.locator('.row-sub').innerText(), 'Acme, Bourg-Exemple · dossier prêt');
    assert.equal(await r1.locator('.logo').innerText(), 'AC');
    assert.equal(await r1.locator('.pill').innerText(), '4,2');
    assert.match(await r1.locator('.pill').getAttribute('class'), /pill-good/);
    assert.equal(await p.page.locator(`${B} [data-open="24"] .pill`).getAttribute('class'), 'pill pill-good'); // exactly 4.0
    assert.equal(await p.page.locator(`${B} [data-open="24"] .pill`).innerText(), '4,0');
    assert.match(await p.page.locator(`${B} [data-open="22"] .pill`).getAttribute('class'), /pill-neutral/);
    assert.equal(await p.page.locator(`${B} [data-open="22"] .row-sub`).innerText(), 'Lambda');
    assert.equal(await r1.evaluate((e) => e.tagName), 'BUTTON');
    // sent and Rejected rows live in Candidatures
    for (const name of ['Borealis', 'Gamma Corp', 'Papa Exemple']) assert.equal(await p.page.locator(B).getByText(name).count(), 0, name);
    // « Plus récentes »: newest first seen; « Dossier prêt »: the ready dossier first
    await sortChip(p, 'recent').click();
    assert.equal(await sortChip(p, 'recent').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await rowNums(p, '#offres-new'), [21, 23, 24]);
    assert.deepEqual(await rowNums(p, '#offres-all'), [1, 22]);
    await sortChip(p, 'dossier').click();
    assert.deepEqual(await rowNums(p, '#offres-all'), [1, 22]);
    // À vérifier: the two rows to check, best score first, their reason, « Garder » and « Écarter »
    await sortChip(p, 'score').click();
    await seg(p, 'verifier').click();
    assert.equal(await seg(p, 'verifier').getAttribute('aria-pressed'), 'true');
    assert.equal(await seg(p, 'decider').getAttribute('aria-pressed'), 'false');
    assert.deepEqual(await rowNums(p, '#offres-verifier'), [10, 15]);
    assert.equal(await p.page.locator(`${B} [data-open="10"] .row-sub`).innerText(), 'Lima Exemple · Lieu à situer : Bourg-Exemple');
    assert.deepEqual(await texts(actRow(p, '[data-num="10"]').locator('button[data-act]')), ['Garder', 'Écarter']);
    assert.equal(await p.page.locator('#offres-list .group-title').count(), 0);
    // Écartées: the company (when the role is the title) and the reason of each row, « Remettre » except on closed rows; triage rows open the posting
    await seg(p, 'ecartees').click();
    const sub = (sel) => p.page.locator(`${B} ${sel} .row-sub`).innerText();
    assert.equal(await sub('[data-open="9"]'), 'Juliet Exemple · Hors zone : Ville-Lointaine, 105 km');
    assert.equal(await sub('[data-open="12"]'), 'Écartée par toi');
    assert.equal(await sub('[data-open="11"]'), 'Offre fermée');
    assert.equal(await sub('[data-open="13"]'), 'Refusée par toi');
    assert.equal(await sub('[data-open="8"]'), '<img src=x onerror=alert(1)> · Refusée par toi'); // SKIP, role « Hacker »
    for (const n of [9, 12]) assert.deepEqual(await texts(actRow(p, `[data-num="${n}"]`).locator('button[data-act]')), ['Remettre'], `#${n}`);
    for (const n of [8, 11, 13]) assert.equal(await actRow(p, `[data-num="${n}"]`).count(), 0, `#${n} closed`);
    const kilo = actRow(p, '[data-url="https://jobs.kilo-exemple.test/offre/12"]');
    assert.equal(await kilo.locator('a.row').getAttribute('href'), 'https://jobs.kilo-exemple.test/offre/12');
    assert.equal(await kilo.locator('a.row').getAttribute('target'), '_blank');
    assert.equal(await kilo.locator('.row-title').innerText(), 'Comptable');
    assert.equal(await kilo.locator('.row-sub').innerText(), 'Kilo Exemple · Hors famille : comptabilité');
    // the hostile SKIP name stays text
    assert.equal(await p.page.locator('#screen-offres img').count(), 0);
    assert.match(await p.page.locator(`${B} [data-open="8"]`).innerText(), /<img src=x onerror=alert\(1\)>/);
    // the chosen segment survives a repaint caused by new data
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await settle(p);
    assert.equal(await seg(p, 'ecartees').getAttribute('aria-pressed'), 'true');
    await shot(p, 'offres-390-ecartees');
    await p.page.waitForTimeout(50);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a visit stored this morning: « Nouvelles depuis hier » is the last 24 h only
  const q = await open({ docs: offresDocs({ visit: '2026-11-27T07:30:00.000Z' }) });
  try {
    assert.deepEqual(await rowNums(q, '#offres-new'), [21, 23]);
    assert.deepEqual(await rowNums(q, '#offres-all'), [1, 24, 22]);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('paste field rejects http link before writing', async () => {
  const p = await open();
  try {
    const field = p.page.getByLabel('Coller le lien d\'une offre');
    assert.equal(await field.getAttribute('type'), 'url');
    assert.equal(await field.getAttribute('id'), 'paste-url');
    const go = p.page.getByRole('button', { name: 'Analyser', exact: true });
    const msg = p.page.locator('#paste-msg');
    for (const [value, re] of [
      ['http://jobs.exemple.test/offre/9', /Le lien doit commencer par https:\/\//],
      ['javascript:alert(1)', /Le lien doit commencer par https:\/\//],
      ['pas un lien', /Le lien doit commencer par https:\/\//],
      ['', /Colle d'abord le lien/],
      // already in the list (app 1's link), or already being analysed (a pending request)
      ['https://jobs.acme.fr/offres/product-manager-42/', /déjà dans ta liste/],
    ]) {
      await field.fill(value);
      await go.click();
      await p.page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#paste-msg')?.textContent || ''), re.source);
      assert.match(await msg.getAttribute('class'), /is-error/, value);
    }
    await p.page.waitForTimeout(100);
    assert.equal((await reqs(p)).filter((r) => r.type === 'analyser').length, 0);
    assert.deepEqual(await sent(p), []);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a link already being analysed (snapshot.analyses or a pending request)
  const q = await open({ docs: analysesDocs() });
  try {
    for (const url of ['https://jobs.exemple.test/offre/1', 'https://jobs.exemple.test/offre/6/']) {
      await q.page.locator('#paste-url').fill(url);
      await q.page.locator('#paste-go').click();
      await q.page.waitForFunction(() => /déjà en cours/.test(document.querySelector('#paste-msg')?.textContent || ''));
    }
    assert.equal((await reqs(q)).filter((r) => r.type === 'analyser').length, 3); // the fixture's q6, q7 and q8 only
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('paste writes analyser and wakes', async () => {
  const p = await open();
  try {
    const more = p.page.getByRole('button', { name: 'Ajouter le texte de l\'annonce' });
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.ok(await p.page.locator('#paste-text').isHidden());
    await more.click();
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    const text = p.page.getByLabel('Texte de l\'annonce');
    assert.equal(await text.evaluate((e) => e.tagName), 'TEXTAREA');
    await p.page.locator('#paste-url').fill('https://jobs.exemple.test/offre/30');
    await text.fill('Poste de responsable.\nCDI à Ville-Témoin.');
    await shot(p, 'offres-390-paste-open');
    await p.page.locator('#paste-go').dblclick();
    await p.page.waitForFunction(() => /Envoyée à Claude/.test(document.querySelector('#paste-msg')?.textContent || ''));
    const rs = (await reqs(p)).filter((r) => r.type === 'analyser');
    assert.equal(rs.length, 1);
    assert.deepEqual({ url: rs[0].url, text: rs[0].text, state: rs[0].state }, { url: 'https://jobs.exemple.test/offre/30', text: 'Poste de responsable.\nCDI à Ville-Témoin.', state: 'pending' });
    assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
    assert.doesNotMatch(await p.page.locator('#paste-msg').getAttribute('class'), /is-error/);
    // the field is emptied, the text box folded; the link shows at the top as « Analyse en cours »
    assert.equal(await p.page.locator('#paste-url').inputValue(), '');
    assert.equal(await p.page.locator('#paste-text').inputValue(), '');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    const row = p.page.locator('#offres-analyses [data-state=en_cours]');
    await row.waitFor();
    assert.equal(await row.locator('.row-title').innerText(), 'jobs.exemple.test/offre/30');
    assert.equal(await row.locator('.row-sub').innerText(), 'Analyse en cours');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // Claude cannot be woken: one request, no comment, « Ce sera fait à la routine de demain matin »
  const q = await open({ comments: { can: 'no_session' } });
  try {
    await q.page.locator('#paste-url').fill('https://jobs.exemple.test/offre/31');
    await q.page.locator('#paste-go').click();
    await q.page.waitForFunction(() => /Ce sera fait à la routine de demain matin/.test(document.querySelector('#paste-msg')?.textContent || ''));
    const rs = (await reqs(q)).filter((r) => r.type === 'analyser');
    assert.equal(rs.length, 1);
    assert.equal(rs[0].text, undefined);
    assert.deepEqual(await sent(q), []);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('analysis rows show en cours and texte requis', async () => {
  const p = await open({ docs: analysesDocs() });
  try {
    const g = p.page.locator('#offres-analyses');
    // at the top, before the segments; texte requis first, then in progress (newest first), then refused
    assert.ok(await g.evaluate((e) => !!(e.compareDocumentPosition(document.querySelector('[data-seg=offres-seg]')) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const rows = await g.locator('[data-state]').evaluateAll((l) => l.map((e) => [e.dataset.state, e.querySelector('.row-sub').textContent, e.dataset.url]));
    assert.deepEqual(rows, [
      ['texte_requis', 'Colle le texte de l\'annonce', 'https://emplois.exemple.test/annonce/3'],
      ['en_cours', 'Analyse en cours', 'https://jobs.exemple.test/offre/8/'],
      ['en_cours', 'Analyse en cours', 'https://jobs.exemple.test/offre/6'],
      ['en_cours', 'Analyse en cours', 'https://jobs.exemple.test/offre/2'],
      ['en_cours', 'Analyse en cours', 'https://jobs.exemple.test/offre/1'],
      ['refusee', 'Refusée : déjà dans ta liste', 'https://jobs.exemple.test/offre/7'],
      ['refusee', 'Refusée : Offre fermée', 'https://jobs.exemple.test/offre/4'],
    ]);
    // the texte requis row is a button (it opens the text sheet); the others open the posting in a new tab
    assert.equal(await g.locator('[data-state=texte_requis]').evaluate((e) => e.tagName), 'BUTTON');
    assert.match(await g.locator('[data-state=texte_requis] .pill').getAttribute('class'), /pill-warn/);
    const a1 = g.locator('[data-url="https://jobs.exemple.test/offre/1"]');
    assert.equal(await a1.evaluate((e) => e.tagName), 'A');
    assert.equal(await a1.getAttribute('target'), '_blank');
    assert.match(await a1.getAttribute('rel'), /noopener/);
    // the done one is not there (it is a row of the list now)
    assert.equal(await g.locator('[data-url="https://jobs.exemple.test/offre/5"]').count(), 0);
    await shot(p, 'offres-390-analyses');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // hostile values stay text; a non-https item is not shown
  const docs = withPart(offresDocs(), 'analyses', [
    { id: 'h1', url: 'https://jobs.exemple.test/<b>x</b>', state: 'refusee', raison: '<img src=x onerror=alert(1)>', requested_at: '2026-11-27T07:00:00.000Z' },
    { id: 'h2', url: 'javascript:alert(1)', state: 'en_attente', raison: null, requested_at: '2026-11-27T07:00:00.000Z' },
    { id: 'h3', url: 'https://jobs.exemple.test/x', state: 'inconnu', raison: null, requested_at: '2026-11-27T07:00:00.000Z' },
  ]);
  const q = await open({ docs });
  try {
    const g = q.page.locator('#offres-analyses');
    assert.equal(await g.locator('[data-state]').count(), 1);
    assert.equal(await g.locator('.row-sub').innerText(), 'Refusée : <img src=x onerror=alert(1)>');
    assert.equal(await q.page.locator('#screen-offres img').count(), 0);
    assert.equal(await q.page.locator('#screen-offres a[href^="javascript"]').count(), 0);
    await q.page.waitForTimeout(50);
    assert.deepEqual(q.dialogs, []);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('texte requis sheet sends text', async () => {
  const p = await open({ docs: analysesDocs() });
  try {
    await p.page.locator('#offres-analyses [data-state=texte_requis]').click();
    const dlg = p.page.locator('#texte-sheet[role=dialog]');
    await dlg.waitFor();
    assert.equal(await dlg.locator('.dlg-title').innerText(), 'Colle le texte de l\'annonce');
    assert.match(await dlg.innerText(), /emplois\.exemple\.test/);
    assert.match(await dlg.innerText(), /Annonce illisible/);
    const area = dlg.getByLabel('Texte de l\'annonce');
    assert.equal(await area.evaluate((e) => e.tagName), 'TEXTAREA');
    await shot(p, 'offres-390-texte-sheet');
    // empty: refused before writing
    await dlg.getByRole('button', { name: 'Analyser' }).click();
    await dlg.locator('.req-err', { hasText: 'Colle le texte' }).waitFor();
    assert.equal((await reqs(p)).filter((r) => r.type === 'analyser').length, 3); // q6, q7 and q8 of the fixture
    await area.fill('Le texte complet de l\'annonce.');
    // two taps in a row (the second one while the first is being written): one request
    await dlg.getByRole('button', { name: 'Analyser' }).evaluate((b) => { b.click(); b.click(); });
    await dlg.waitFor({ state: 'detached' });
    const rs = (await reqs(p)).filter((r) => r.type === 'analyser' && r.url === 'https://emplois.exemple.test/annonce/3');
    assert.equal(rs.length, 1);
    assert.equal(rs[0].text, 'Le texte complet de l\'annonce.');
    assert.equal(rs[0].state, 'pending');
    assert.deepEqual(await sent(p), [`Cap : nouvelle demande ${rs[0].id}`]);
    await p.page.locator('#toasts .toast', { hasText: 'Envoyée à Claude' }).waitFor();
    // the row now reads « Analyse en cours » (the pending request wins over the snapshot's texte_requis)
    await p.page.locator('#offres-analyses [data-url="https://emplois.exemple.test/annonce/3"][data-state=en_cours]').waitFor();
    // the focus goes back to that link's row, rebuilt as « Analyse en cours »
    await settle(p);
    assert.deepEqual(await p.page.evaluate(() => [document.activeElement?.dataset.url, document.activeElement?.dataset.state]), ['https://emplois.exemple.test/annonce/3', 'en_cours']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('verifier and ecartees actions write one request each and say whether Claude was woken', async () => {
  const p = await open();
  try {
    await seg(p, 'verifier').click();
    const row10 = actRow(p, '[data-num="10"]');
    await row10.getByRole('button', { name: 'Garder' }).dblclick();
    await row10.locator('.acts-done', { hasText: 'Envoyée à Claude' }).waitFor();
    assert.equal(await row10.locator('button[data-act]').count(), 0);
    // the focus stays on what replaced the button, through the rebuilds the new request causes
    await settle(p);
    assert.deepEqual(await p.page.evaluate(() => [document.activeElement?.className, document.activeElement?.closest('li.row-acts')?.dataset.key]), ['acts-done', 'n10']);
    const row15 = actRow(p, '[data-num="15"]');
    await row15.getByRole('button', { name: 'Écarter' }).click();
    await row15.locator('.acts-done', { hasText: 'Envoyée à Claude' }).waitFor();
    await seg(p, 'ecartees').click();
    const kilo = actRow(p, '[data-url="https://jobs.kilo-exemple.test/offre/12"]');
    await kilo.getByRole('button', { name: 'Remettre' }).click();
    await kilo.locator('.acts-done', { hasText: 'Envoyée à Claude' }).waitFor();
    const row9 = actRow(p, '[data-num="9"]');
    await row9.getByRole('button', { name: 'Remettre' }).click();
    await row9.locator('.acts-done', { hasText: 'Envoyée à Claude' }).waitFor();
    const sorts = (await reqs(p)).filter((r) => ['remettre', 'ecarter', 'remettre_url'].includes(r.type));
    assert.deepEqual(sorts.map((r) => [r.type, r.ref ?? r.url]).sort(), [['ecarter', 15], ['remettre', 10], ['remettre', 9], ['remettre_url', 'https://jobs.kilo-exemple.test/offre/12']]);
    assert.equal((await sent(p)).length, 4);
    // back on À vérifier, a repaint keeps what was said
    await seg(p, 'verifier').click();
    assert.equal(await actRow(p, '[data-num="10"]').locator('.acts-done').innerText(), 'Envoyée à Claude');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a request pending on load (its wake not known here) reads « Demandé »; with no session, the routine will do it
  const docs = { ...offresDocs(), 'requests/r1': { type: 'remettre', ref: 9, created_at: '2026-11-27T08:00:00.000Z', state: 'pending' },
    'requests/r2': { type: 'remettre_url', url: 'https://careers.hotel-exemple.test/offres/77', created_at: '2026-11-27T08:00:00.000Z', state: 'pending' } };
  const o = await open({ docs });
  try {
    await seg(o, 'ecartees').click();
    await o.page.waitForFunction(() => window.__calls.some((c) => c.fn === 'canSendToClaude'));
    await settle(o);
    for (const sel of ['[data-num="9"]', '[data-url="https://careers.hotel-exemple.test/offres/77"]']) {
      assert.equal(await actRow(o, sel).locator('.acts-done').innerText(), 'Demandé', sel);
    }
    assert.deepEqual(o.errors, []);
  } finally { await o.close(); }
  const q = await open({ docs, comments: { can: 'no_session' } });
  try {
    await seg(q, 'ecartees').click();
    for (const sel of ['[data-num="9"]', '[data-url="https://careers.hotel-exemple.test/offres/77"]']) {
      await actRow(q, sel).locator('.acts-done', { hasText: 'Ce sera fait à la routine de demain matin' }).waitFor();
      assert.equal(await actRow(q, sel).locator('button[data-act]').count(), 0, sel);
    }
    const row12 = actRow(q, '[data-num="12"]');
    await row12.getByRole('button', { name: 'Remettre' }).click();
    await row12.locator('.acts-done', { hasText: 'Ce sera fait à la routine de demain matin' }).waitFor();
    assert.deepEqual(await sent(q), []);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('a row opens the sheet on a phone; focus goes back to the row on close', async () => {
  const p = await open();
  try {
    const row = p.page.locator(`${B} [data-open="21"]`);
    await row.focus();
    await row.click();
    const dlg = p.page.locator('#app-detail[role=dialog]');
    await dlg.waitFor();
    assert.match(await dlg.locator('.fiche-co').innerText(), /Kappa Conseil/);
    assert.equal(await p.page.locator('#offres-pane').isVisible(), false);
    await p.page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    assert.equal(await p.page.evaluate(() => document.activeElement?.dataset.open), '21');
    // a row of a folded segment opens its sheet too
    await seg(p, 'ecartees').click();
    await p.page.locator(`${B} [data-open="9"]`).click();
    await dlg.waitFor();
    assert.match(await dlg.locator('.fiche-co').innerText(), /Juliet Exemple/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('split view at 1280px', async () => {
  const p = await open({ docs: analysesDocs(), device: DESKTOP });
  try {
    const list = p.page.locator('#offres-main');
    const pane = p.page.locator('#offres-pane');
    assert.ok(await pane.isVisible());
    const [l, r] = [await list.boundingBox(), await pane.boundingBox()];
    assert.ok(r.x >= l.x + l.width - 1, `pane ${r.x} starts after the list ${l.x + l.width}`);
    assert.ok(l.width >= 380 && r.width >= 380, `${l.width} / ${r.width}`);
    assert.ok(Math.abs(r.y - l.y) < 4, 'side by side');
    assert.match(await pane.innerText(), /Choisis une offre/);
    // a row shows its sheet in the pane, not in a dialog; the row is marked as the one shown
    await p.page.locator(`${B} [data-open="21"]`).click();
    await pane.locator('[data-sec=head]').waitFor();
    assert.match(await pane.locator('.fiche-co').innerText(), /Kappa Conseil/);
    assert.equal(await p.page.locator('.dlg[role=dialog]').count(), 0);
    assert.equal(await p.page.locator(`${B} [data-open="21"]`).getAttribute('aria-current'), 'true');
    assert.equal(await p.page.locator(`${B} [data-open="1"]`).getAttribute('aria-current'), null);
    // a value typed in the pane survives a repaint caused by new data
    await pane.locator('.form-row[data-fill=mobility]').click();
    await pane.getByLabel('Mobilité').fill('à garder');
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await settle(p);
    assert.equal(await pane.getByLabel('Mobilité').inputValue(), 'à garder');
    // another row replaces it
    await p.page.locator(`${B} [data-open="1"]`).click();
    await p.page.waitForFunction(() => /Acme/.test(document.querySelector('#offres-pane .fiche-co')?.textContent || ''));
    assert.equal(await p.page.locator(`${B} [data-open="21"]`).getAttribute('aria-current'), null);
    // no horizontal overflow
    const sw = await p.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(sw <= 0, `overflow ${sw}`);
    await p.page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
    await settle(p);
    await shot(p, 'offres-1280-split');
    await p.page.locator('#paste-more').click();
    await shot(p, 'offres-1280-paste-open');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// No horizontal overflow and 44px targets, paste field open, analyses shown, each segment.
const overflow = () => {
  const W = document.documentElement.clientWidth;
  const bad = [];
  for (const el of document.querySelectorAll('#screen-offres *')) {
    if (el.closest('.scroll') && !el.classList.contains('scroll')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > W + 1 || r.left < -1) bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} [${Math.round(r.left)}, ${Math.round(r.right)}]`);
  }
  return { sw: document.documentElement.scrollWidth, W, bad: bad.slice(0, 6) };
};
const tooSmall = () => [...document.querySelectorAll('#screen-offres :is(button, a[href], input, textarea)')]
  .map((el) => ({ el, r: el.getBoundingClientRect() }))
  .filter(({ r }) => r.width > 0 && r.height > 0 && r.height < 44)
  .map(({ el, r }) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.textContent.trim().slice(0, 20)}" ${Math.round(r.height)}px`);
for (const width of [360, 390]) {
  test(`Offres at ${width}px: no horizontal overflow, every control at least 44px tall`, async () => {
    const docs = analysesDocs();
    patchApp(docs, 21, { company: 'Société de conseil en transformation numérique et organisationnelle du Grand Ouest', role: 'Responsable produit senior plateformes de données et intelligence artificielle' });
    const p = await open({ docs, device: { width, height: 900 } });
    try {
      await p.page.locator('#paste-more').click();
      for (const s of ['decider', 'verifier', 'ecartees']) {
        await seg(p, s).click();
        const r = await p.page.evaluate(overflow);
        assert.ok(r.sw <= r.W, `${s}: scrollWidth ${r.sw} > ${r.W}`);
        assert.deepEqual(r.bad, [], s);
        assert.deepEqual(await p.page.evaluate(tooSmall), [], s);
      }
      assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('empty segments say so; an empty snapshot keeps the paste field', async () => {
  const docs = structuredClone(DOCS);
  for (const a of appsPart(docs).items) if (a.status === 'Evaluated' || a.status === 'SKIP') a.status = 'Applied';
  docs[Object.keys(docs).find((k) => k.startsWith('snapshot/ecartees_triage-'))].items = [];
  const p = await open({ docs });
  try {
    assert.deepEqual(await texts(p.page.locator(`${B} [data-seg=offres-seg]`)), ['À décider 0', 'À vérifier 0', 'Écartées 0']);
    assert.match(await p.page.locator(`${B} .empty-inline`).innerText(), /Aucune offre à décider/);
    assert.ok(await p.page.locator('#paste-url').isVisible());
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a validated offer not sent yet stays in À décider, « validée », first under « Dossier prêt »', async () => {
  const docs = offresDocs();
  const d1 = appsPart(docs).items.find((a) => a.num === 1).dossier;
  appsPart(docs).items.push({ num: 25, company: 'Omicron Exemple', role: 'Chargée de mission', commune: 'Ville-Témoin', status: 'Evaluated', score: 3.2,
    tri: kept(SORT_AT), first_seen_at: '2026-11-19T06:00:00.000Z', date: '2026-11-19', dossier: { ...d1, validated_at: '2026-11-26T09:00:00Z' } });
  const p = await open({ docs });
  try {
    assert.deepEqual(await texts(p.page.locator(`${B} [data-seg=offres-seg]`)), ['À décider 6', 'À vérifier 2', 'Écartées 7']);
    assert.equal(await p.page.locator(`${B} [data-open="25"] .row-sub`).innerText(), 'Omicron Exemple, Ville-Témoin · validée');
    assert.deepEqual(await rowNums(p, '#offres-all'), [1, 25, 22]);
    await sortChip(p, 'dossier').click();
    assert.deepEqual(await rowNums(p, '#offres-all'), [1, 25, 22]); // both ready dossiers first, then by score
    await sortChip(p, 'recent').click();
    assert.deepEqual(await rowNums(p, '#offres-all'), [1, 25, 22]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an empty db (no snapshot yet) still shows the paste field, which writes the link', async () => {
  const p = await open({ docs: {} });
  try {
    assert.match(await p.page.locator(`${B} .empty`).innerText(), /Aucune offre/);
    assert.ok(await p.page.locator('#paste-url').isVisible());
    assert.equal(await p.page.locator(`${B} [data-seg]`).count(), 0);
    await p.page.locator('#paste-url').fill('http://jobs.exemple.test/offre/40');
    await p.page.locator('#paste-go').click();
    await p.page.locator('#paste-msg.is-error', { hasText: 'https://' }).waitFor();
    await p.page.locator('#paste-url').fill('https://jobs.exemple.test/offre/40');
    await p.page.locator('#paste-go').click();
    await p.page.waitForFunction(() => /Envoyée à Claude/.test(document.querySelector('#paste-msg')?.textContent || ''));
    const rs = (await reqs(p)).filter((r) => r.type === 'analyser');
    assert.deepEqual(rs.map((r) => [r.url, r.state]), [['https://jobs.exemple.test/offre/40', 'pending']]);
    await p.page.locator('#offres-analyses [data-state=en_cours]').waitFor();
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a refused sort request gives the row its buttons back; a « $& » in a link stays as written', async () => {
  const odd = 'https://jobs.kilo-exemple.test/offre/12?a=$&b=$1';
  const docs = offresDocs();
  docs[Object.keys(docs).find((k) => k.startsWith('snapshot/ecartees_triage-'))].items[1].url = odd;
  const p = await open({ docs });
  try {
    await seg(p, 'ecartees').click();
    const kilo = actRow(p, `[data-url="${odd}"]`);
    assert.equal(await kilo.count(), 1);
    assert.equal(await kilo.locator('a.row').getAttribute('data-url'), odd);
    // Claude refuses « Remettre » of row 9: « Envoyée à Claude » gives way to the button again
    const row9 = actRow(p, '[data-num="9"]');
    await row9.getByRole('button', { name: 'Remettre' }).click();
    await row9.locator('.acts-done', { hasText: 'Envoyée à Claude' }).waitFor();
    await p.page.evaluate(async () => {
      const db = await claude.use('db');
      const [id] = Object.entries(window.__fake.db.docs).find(([k, v]) => k.startsWith('requests/') && v.type === 'remettre' && v.ref === 9);
      await db.collection('requests').doc(id.slice(9)).set({ ...window.__fake.db.docs[id], state: 'rejected', reason: 'row not found', applied_at: '2026-11-27T09:30:00.000Z' });
    });
    await row9.getByRole('button', { name: 'Remettre' }).waitFor();
    assert.equal(await row9.locator('.acts-done').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});
