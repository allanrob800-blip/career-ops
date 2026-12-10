// Offres on the fixture snapshot (and an empty db), plus the application sheet (Espace CV, CV viewer) opened through
// CapApp.openApp, until Tasks 9 and 10 of the refonte replace them; layout and touch targets on every tab.
// The shell itself (tabs, style, row helpers) is in shell.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, EMAILS, EVENTS, NOW } from './fixtures.mjs';

const SHOTS = join(tmpdir(), 'cap-shots');
const EVERY = ['aujourdhui', 'offres', 'candidatures', 'documents'];

let server, browser, DOCS;
before(async () => { DOCS = fixtureDocs(); server = await startServer(); browser = await launchBrowser(); mkdirSync(SHOTS, { recursive: true }); });
after(async () => { await browser?.close(); await server?.close(); });

async function open(opts = {}) {
  const { docs = DOCS, mcp = {}, downloads, ...rest } = opts;
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS, ...mcp }, ...(downloads ? { downloads } : {}) };
  const p = await openPage(browser, { url: server.url, now: NOW, fake, ...rest });
  p.page.setDefaultTimeout(5000);
  p.dialogs = [];
  p.page.on('dialog', (d) => { p.dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  return p;
}
const body = (name) => `#screen-${name} .screen-body`;
async function go(p, name, view = name) {
  await p.page.evaluate((n) => { location.hash = n; }, name);
  await p.page.waitForFunction(([sel, v]) => document.querySelector(sel)?.dataset.view === v, [body(name), view]);
  await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

// Extra fictitious rows, added to the first apps part.
const addApps = (docs, rows) => {
  const k = Object.keys(docs).find((x) => x.startsWith('snapshot/apps-'));
  docs[k].items.push(...rows.map((r) => ({ company: `Société ${r.num}`, role: 'Chargée d\'affaires', url: null, score: null, date: '2026-11-20', report_num: null, applied_on: null, tri: null, dossier: null, ...r })));
  return docs;
};
// Fixture rows: 1 Evaluated kept (4.2, ready dossier not validated), 2 Applied, 3 Applied → to check, 4 Applied → Offer,
// 5 Responded, 6 Interview, 7 Rejected, 8 SKIP → Evaluated without a verdict (2.1); plus 9 set aside, 10 Speculative,
// 11 kept with a validated dossier (4.6), 12 Hired, 13 kept (3.0).
function dashboardDocs() {
  const docs = structuredClone(DOCS);
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, tri: { verdict: 'a_verifier', raison: 'Secteur de terrain à préciser', par_candidat: false, at: '2026-11-26T06:10:00.000Z' } });
  patchApp(docs, 4, { status: 'Offer' });
  patchApp(docs, 8, { status: 'Evaluated', tri: null });
  addApps(docs, [
    { num: 9, status: 'Evaluated', score: 3.4, tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-11-26T06:10:00.000Z' } },
    { num: 10, status: 'Speculative', score: 3.6 },
    { num: 11, status: 'Evaluated', company: 'Horizon Conseil', role: 'Ingénieure commerciale', commune: 'Bourg-Exemple', score: 4.6, tri: { verdict: 'garde', raison: null, par_candidat: false, at: '2026-11-26T06:10:00.000Z' }, dossier: { ...dossierOf(1), validated_at: '2026-11-26T09:00:00Z' } },
    { num: 12, status: 'Hired', score: 4.1 },
    { num: 13, status: 'Evaluated', company: 'Isard Industrie', role: 'Technico-commerciale', commune: 'Ville-Témoin', score: 3.0, tri: { verdict: 'garde', raison: null, par_candidat: true, at: '2026-11-26T06:10:00.000Z' } },
  ]);
  return docs;
}

test('hostile company name renders as text everywhere, no img, no dialog', async () => {
  const p = await open();
  try {
    for (const s of EVERY) {
      await go(p, s);
      assert.equal(await p.page.locator('img[src=x]').count(), 0, `img on ${s}`);
    }
    await go(p, 'offres');
    await p.page.evaluate(() => CapApp.openApp(8));
    await p.page.locator('#app-detail').waitFor();
    assert.ok(await p.page.locator('#app-detail').getByText('<img src=x').first().isVisible());
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

const withApps = (patches, extraOffers) => {
  const docs = structuredClone(DOCS);
  for (const [k, v] of Object.entries(docs)) {
    if (k.startsWith('snapshot/apps-')) for (const a of v.items) if (patches[a.num]) Object.assign(a, patches[a.num]);
    if (k.startsWith('snapshot/offers-') && extraOffers) v.items = extraOffers;
  }
  return docs;
};
const chipTexts = (p) => p.page.locator('.fchip').evaluateAll((bs) => bs.map((b) => b.innerText.replace(/\s+/g, ' ').trim()));
const chip = (p, label) => p.page.locator('.fchip', { hasText: label });

test('Offres: chips with counts, default chip is Prêtes, then À décider when nothing is ready', async () => {
  const p = await open();
  try {
    await go(p, 'offres');
    // Acme (kept, ready dossier not validated) is both « à décider » and « prête »; no « Closes » chip any more
    assert.deepEqual(await chipTexts(p), ['À décider 1', 'Prêtes 1', 'Envoyées 5', 'À évaluer 3']);
    assert.equal(await chip(p, 'Prêtes').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await p.page.locator('.offer:visible .offer-co').allInnerTexts(), ['Acme']);
    await chip(p, 'Envoyées').click();
    assert.equal(await p.page.locator('.offer:visible').count(), 5);
    assert.ok(await p.page.locator('.offer:visible', { hasText: 'Foxtrot' }).isVisible()); // Interview, even with a dossier
    // Rejected (Gamma Corp) lives in Suivi only; SKIP (the hostile name, « Hacker ») sits in Écartées
    assert.equal(await p.page.locator('#screen-offres').getByText('Gamma Corp').count(), 0);
    assert.equal(await p.page.locator('.offers .offer[data-num="8"]').count(), 0);
    assert.equal(await p.page.locator('#grp-ecartees .grp-row[data-num="8"]').count(), 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no ready dossier: Evaluated rows go to À décider, which becomes the default; an empty chip (Prêtes, À évaluer) is hidden
  const docs = withApps({ 1: { dossier: null } }, []);
  const q = await open({ docs });
  try {
    await go(q, 'offres');
    assert.deepEqual(await chipTexts(q), ['À décider 1', 'Envoyées 5']);
    assert.equal(await chip(q, 'À décider').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await q.page.locator('.offer:visible .offer-co').allInnerTexts(), ['Acme']);
    // a dossier to check or to redo is « Prêtes » too
    for (const state of ['a_verifier', 'a_refaire']) {
      const r = await open({ docs: withApps({ 1: { dossier: { ...DOCS['snapshot/apps-g20261127T090000000Z-0'].items[0].dossier, state } } }) });
      try { await go(r, 'offres'); assert.match((await chipTexts(r))[1], /^Prêtes 1$/); } finally { await r.close(); }
    }
  } finally { await q.close(); }
});

test('Offres: score sort by default, date sort on request; rows show company, role, score, badges', async () => {
  const p = await open();
  try {
    await go(p, 'offres');
    await chip(p, 'Envoyées').click();
    assert.deepEqual(await p.page.locator('.offer:visible .offer-co').allInnerTexts(), ['Foxtrot', 'Echo Systems', 'Cobalt SAS', 'Borealis', 'Delta Labs']);
    await p.page.locator('[data-sort="date"]').click();
    const byDate = await p.page.locator('.offer:visible .offer-co').allInnerTexts();
    assert.equal(byDate.length, 5);
    assert.equal(await p.page.locator('[data-sort="date"]').getAttribute('aria-pressed'), 'true');
    await p.page.locator('[data-sort="score"]').click();
    assert.equal((await p.page.locator('.offer:visible .offer-co').allInnerTexts())[0], 'Foxtrot');
    await chip(p, 'Prêtes').click();
    const row = p.page.locator('.offer:visible').first();
    const t = await row.innerText();
    assert.match(t, /Acme/); assert.match(t, /Product Manager/); assert.match(t, /4,2/);
    assert.equal(await row.locator('.cv-mark').count(), 1); // CV mark: the fixture app has CV pages
    assert.match(await row.locator('.dossier-badge').innerText(), /Prêt/); // dossier badge
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres: sort by date puts the newest evaluation first', async () => {
  const docs = withApps({ 2: { date: '2026-11-26' }, 3: { date: '2026-11-01' } });
  const p = await open({ docs });
  try {
    await go(p, 'offres');
    await chip(p, 'Envoyées').click();
    await p.page.locator('[data-sort="date"]').click();
    const order = await p.page.locator('.offer:visible .offer-co').allInnerTexts();
    assert.ok(order.indexOf('Borealis') < order.indexOf('Cobalt SAS'));
  } finally { await p.close(); }
});

test('Offres: « ? via Cabinet Nord » when the company is unknown; pending badge on the row', async () => {
  const docs = withApps({ 3: { company: '?', via: 'Cabinet Nord' }, 1: { dossier: null } });
  const p = await open({ docs });
  try {
    await go(p, 'offres');
    await chip(p, 'Envoyées').click();
    assert.match(await p.page.locator('.offer:visible', { hasText: 'Engineering Manager' }).locator('.offer-co').innerText(), /^\? via Cabinet Nord$/);
    await p.page.evaluate(() => CapData.requestNote(3, 'une note'));
    await p.page.waitForFunction(() => /En attente de synchronisation/.test(document.querySelector('.offer:not([hidden])[data-num="3"]')?.textContent || ''));
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres: age badge. red only for a published date beyond 21 days, neutral « vue le », none without a date', async () => {
  const docs = withApps({
    4: { posted: { on: '2026-10-30', basis: 'publiee', days: 28 } },
    3: { posted: { on: '2026-11-25', basis: 'publiee', days: 2 } },
    2: { posted: { on: '2026-12-02', basis: 'vue', days: 45 } },
    5: { posted: { on: '2026-09-01', basis: 'vue', days: 87 } },
    6: { posted: null },
  });
  const p = await open({ docs });
  try {
    await go(p, 'offres');
    await chip(p, 'Envoyées').click();
    const badge = (co) => p.page.locator('.offer:visible', { hasText: co }).locator('.age-badge');
    assert.match(await badge('Delta Labs').innerText(), /annonce de 28 jours/);
    assert.ok(await badge('Delta Labs').evaluate((e) => e.classList.contains('badge-late')));
    assert.match(await badge('Cobalt SAS').innerText(), /annonce de 2 jours/);
    assert.ok(!(await badge('Cobalt SAS').evaluate((e) => e.classList.contains('badge-late'))));
    assert.match(await badge('Borealis').innerText(), /vue le 2 déc\./);
    assert.ok(!(await badge('Borealis').evaluate((e) => e.classList.contains('badge-late'))));
    assert.match(await badge('Echo Systems').innerText(), /vue le 1 sept\.|vue le 1er sept\./);
    assert.ok(!(await badge('Echo Systems').evaluate((e) => e.classList.contains('badge-late'))));
    assert.equal(await badge('Foxtrot').count(), 0);
    // CapUI.ageBadge on odd data: no badge, no throw
    const odd = await p.page.evaluate(() => [null, {}, { posted: 'x' }, { posted: { on: 'pas une date', basis: 'publiee', days: 3 } },
      { posted: { on: '2999-01-01', basis: 'publiee', days: -5 } }, { posted: { on: '2026-11-01', basis: 'autre', days: 3 } }].map((a) => CapUI.ageBadge(a)));
    assert.deepEqual(odd, ['', '', '', '', '', '']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres: a row click opens the sheet (#app-detail); javascript: url in À évaluer is never a link; https links kept', async () => {
  const p = await open();
  try {
    await go(p, 'offres');
    await chip(p, 'Prêtes').click();
    await p.page.locator('.offer:visible .row-open').first().click();
    await p.page.locator('#app-detail').waitFor();
    assert.match(await p.page.locator('#app-detail').innerText(), /Acme/);
    await p.page.keyboard.press('Escape');
    await chip(p, 'À évaluer').click();
    assert.equal(await p.page.locator('a[href^="javascript"]').count(), 0);
    assert.ok(await p.page.locator('.offer:visible', { hasText: 'Evil Corp' }).isVisible());
    assert.ok(await p.page.locator('a[href^="https://jobs.acme.fr/"]').count() >= 1);
    assert.equal(await p.page.locator('#offer-none').isHidden(), true);
    await p.page.locator('#offer-filter').fill('evil');
    assert.equal(await p.page.locator('.offer:visible').count(), 1);
    await p.page.locator('#offer-filter').fill('');
    // the report panel from a Prêtes row
    await chip(p, 'Prêtes').click();
    await p.page.locator('.offer:visible', { hasText: 'Acme' }).locator('button[data-report]').click();
    const dlg = p.page.locator('.dlg[role=dialog][aria-modal=true]');
    assert.ok(await dlg.isVisible());
    const txt = await dlg.innerText();
    assert.match(txt, /Product \/ Platform/);
    assert.match(txt, /five years leading product teams/);
    assert.doesNotMatch(txt, /[✅❌⚠]/u);
    await p.page.keyboard.press('Escape');
    assert.equal(await dlg.count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres: CapApp.openApp opens the sheet of a row on another chip', async () => {
  const p = await open();
  try {
    await go(p, 'offres');
    await p.page.evaluate(() => CapApp.openApp(7));
    await p.page.locator('#app-detail').waitFor();
    assert.match(await p.page.locator('#app-detail').innerText(), /Gamma Corp/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- Offres (Task 12): the kept offers by chip, then « À vérifier » and « Écartées », folded ----
// Base fixture plus: 9 set aside by the sort, 10 and 15 to check, 11 closed (offre fermée), 12 set aside by the
// candidate, 13 refused by the candidate, 14 Rejected (Suivi only).
const SORT_AT = '2026-11-26T06:10:00.000Z';
function sortDocs() {
  return addApps(structuredClone(DOCS), [
    { num: 9, status: 'Evaluated', company: 'Juliet Exemple', score: 3.9, tri: { verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km', par_candidat: false, at: SORT_AT } },
    { num: 10, status: 'Evaluated', company: 'Lima Exemple', score: 3.7, commune: 'Bourg-Exemple', tri: { verdict: 'a_verifier', raison: 'Lieu à situer : Bourg-Exemple', par_candidat: false, at: SORT_AT } },
    { num: 11, status: 'Discarded', company: 'Mike Exemple', score: 3.2, offre_fermee: true },
    { num: 12, status: 'Evaluated', company: 'November Exemple', score: 4.1, tri: { verdict: 'ecarte', raison: null, par_candidat: true, at: SORT_AT } },
    { num: 13, status: 'Discarded', company: 'Oscar Exemple', score: 3.0, offre_fermee: false },
    { num: 14, status: 'Rejected', company: 'Papa Exemple', score: 3.3 },
    { num: 15, status: 'Evaluated', company: 'Quebec Exemple', score: 3.5, tri: { verdict: 'a_verifier', raison: 'Poste de terrain : secteur à préciser', par_candidat: false, at: SORT_AT } },
  ]);
}
const grpRow = (p, grp, sel) => p.page.locator(`#grp-${grp} .grp-row${sel}`);
const allChipNums = async (p) => {
  const out = new Set();
  for (const k of await p.page.locator('.fchip').evaluateAll((bs) => bs.map((b) => b.dataset.chip))) {
    await p.page.locator(`.fchip[data-chip=${k}]`).click();
    for (const n of await p.page.locator('.offers .offer[data-num]').evaluateAll((l) => l.map((e) => e.dataset.num))) out.add(Number(n));
  }
  return [...out].sort((a, b) => a - b);
};

test('Offres: set-aside, to-check, closed and Rejected rows are not in the list; the two groups start folded, as real disclosure buttons', async () => {
  const p = await open({ docs: sortDocs() });
  try {
    await go(p, 'offres');
    assert.deepEqual(await allChipNums(p), [1, 2, 3, 4, 5, 6]); // kept and sent rows only
    assert.equal(await p.page.locator('#screen-offres').getByText('Papa Exemple').count(), 0); // Rejected: Suivi only
    // no Liste / Carte control in delivery 1
    assert.equal(await p.page.locator('#screen-offres').getByRole('button', { name: 'Carte', exact: true }).count(), 0);
    for (const [grp, label] of [['verifier', 'À vérifier (2)'], ['ecartees', 'Écartées (7)']]) {
      const btn = p.page.locator(`#grp-${grp}-btn`);
      assert.equal((await btn.innerText()).replace(/\s+/g, ' ').trim(), label);
      assert.equal(await btn.evaluate((b) => b.tagName), 'BUTTON');
      assert.equal(await btn.getAttribute('aria-expanded'), 'false');
      assert.equal(await btn.getAttribute('aria-controls'), `grp-${grp}`);
      assert.ok(await p.page.locator(`#grp-${grp}`).isHidden());
      assert.ok((await btn.boundingBox()).height >= 44);
    }
    // keyboard: Enter opens, Space closes
    await p.page.locator('#grp-verifier-btn').focus();
    await p.page.keyboard.press('Enter');
    assert.equal(await p.page.locator('#grp-verifier-btn').getAttribute('aria-expanded'), 'true');
    assert.ok(await p.page.locator('#grp-verifier').isVisible());
    await p.page.keyboard.press('Space');
    assert.equal(await p.page.locator('#grp-verifier-btn').getAttribute('aria-expanded'), 'false');
    assert.ok(await p.page.locator('#grp-verifier').isHidden());
    // Écartées: reasons on one line (full text in title), Remettre except on closed rows
    await p.page.locator('#grp-ecartees-btn').click();
    assert.ok(await p.page.locator('#grp-ecartees').isVisible());
    const reason = (sel) => grpRow(p, 'ecartees', sel).locator('.grp-why');
    assert.equal(await reason('[data-num="9"]').innerText(), 'Hors zone : Ville-Lointaine, 105 km');
    assert.equal(await reason('[data-num="9"]').getAttribute('title'), 'Hors zone : Ville-Lointaine, 105 km');
    assert.equal(await reason('[data-num="9"]').evaluate((e) => getComputedStyle(e).whiteSpace), 'nowrap');
    assert.equal(await reason('[data-num="12"]').innerText(), 'Écartée par toi');
    assert.equal(await reason('[data-num="11"]').innerText(), 'Offre fermée');
    assert.equal(await reason('[data-num="13"]').innerText(), 'Refusée par toi');
    assert.equal(await reason('[data-num="8"]').innerText(), 'Refusée par toi'); // SKIP
    assert.equal(await reason('[data-url="https://jobs.kilo-exemple.test/offre/12"]').innerText(), 'Hors famille : comptabilité');
    for (const n of [9, 12]) assert.equal(await grpRow(p, 'ecartees', `[data-num="${n}"]`).getByRole('button', { name: 'Remettre' }).count(), 1, `#${n}`);
    for (const n of [8, 11, 13]) assert.equal(await grpRow(p, 'ecartees', `[data-num="${n}"]`).locator('button.grp-act').count(), 0, `#${n} closed`);
    assert.equal(await grpRow(p, 'ecartees', '[data-url]').getByRole('button', { name: 'Remettre' }).count(), 2);
    // the hostile SKIP name stays text
    assert.equal(await p.page.locator('#screen-offres img').count(), 0);
    assert.match(await grpRow(p, 'ecartees', '[data-num="8"]').innerText(), /<img src=x onerror=alert\(1\)>/);
    // a row of an evaluated offer opens its sheet
    await grpRow(p, 'ecartees', '[data-num="9"]').locator('.row-open').click();
    await p.page.locator('#app-detail').waitFor();
    assert.match(await p.page.locator('#app-detail .dlg-title').innerText(), /Juliet Exemple/);
    await p.page.keyboard.press('Escape');
    await p.page.waitForTimeout(50);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres « À vérifier »: Garder → one remettre request and « Demandé »; Écarter → ecarter; a pending request reads « Demandé » on load', async () => {
  const p = await open({ docs: sortDocs() });
  try {
    await go(p, 'offres');
    await p.page.locator('#grp-verifier-btn').click();
    const row10 = grpRow(p, 'verifier', '[data-num="10"]');
    assert.equal(await row10.locator('.grp-why').innerText(), 'Lieu à situer : Bourg-Exemple');
    await row10.getByRole('button', { name: 'Garder' }).dblclick();
    await row10.locator('.grp-done', { hasText: 'Demandé' }).waitFor();
    assert.equal(await row10.locator('button.grp-act').count(), 0);
    await p.page.waitForTimeout(100);
    const sortReqs = async () => (await requests(p)).filter((r) => ['remettre', 'ecarter', 'remettre_url'].includes(r.type)).map((r) => [r.type, r.ref ?? r.url, r.state]);
    assert.deepEqual(await sortReqs(), [['remettre', 10, 'pending']]);
    const row15 = grpRow(p, 'verifier', '[data-num="15"]');
    await row15.getByRole('button', { name: 'Écarter' }).click();
    await row15.locator('.grp-done', { hasText: 'Demandé' }).waitFor();
    assert.deepEqual(await sortReqs(), [['remettre', 10, 'pending'], ['ecarter', 15, 'pending']]);
    // the group stays open after the rebuild the new requests cause
    assert.equal(await p.page.locator('#grp-verifier-btn').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const docs = { ...sortDocs(), 'requests/r1': { type: 'remettre', ref: 9, created_at: '2026-11-27T08:00:00.000Z', state: 'pending' },
    'requests/r2': { type: 'remettre_url', url: 'https://careers.hotel-exemple.test/offres/77', created_at: '2026-11-27T08:00:00.000Z', state: 'pending' } };
  const q = await open({ docs });
  try {
    await go(q, 'offres');
    await q.page.locator('#grp-ecartees-btn').click();
    for (const sel of ['[data-num="9"]', '[data-url="https://careers.hotel-exemple.test/offres/77"]']) {
      assert.equal(await grpRow(q, 'ecartees', sel).locator('.grp-done').innerText(), 'Demandé', sel);
      assert.equal(await grpRow(q, 'ecartees', sel).locator('button.grp-act').count(), 0, sel);
    }
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('Offres « Écartées »: Remettre sends remettre for an evaluated offer, remettre_url for one of the triage; then « Demandé »', async () => {
  const p = await open({ docs: sortDocs() });
  try {
    await go(p, 'offres');
    await p.page.locator('#grp-ecartees-btn').click();
    const kilo = grpRow(p, 'ecartees', '[data-url="https://jobs.kilo-exemple.test/offre/12"]');
    assert.match(await kilo.innerText(), /Kilo Exemple/);
    assert.match(await kilo.innerText(), /Comptable/);
    await kilo.getByRole('button', { name: 'Remettre' }).click();
    await kilo.locator('.grp-done', { hasText: 'Demandé' }).waitFor();
    const row9 = grpRow(p, 'ecartees', '[data-num="9"]');
    await row9.getByRole('button', { name: 'Remettre' }).click();
    await row9.locator('.grp-done', { hasText: 'Demandé' }).waitFor();
    const reqs = (await requests(p)).filter((r) => r.type.startsWith('remettre'));
    assert.deepEqual(reqs.map((r) => [r.type, r.ref ?? r.url]).sort(), [['remettre', 9], ['remettre_url', 'https://jobs.kilo-exemple.test/offre/12']]);
    // a later rebuild keeps « Demandé » (the url one included)
    await p.page.evaluate(() => CapData.requestNote(2, 'une note'));
    await p.page.waitForTimeout(100);
    assert.equal(await kilo.locator('.grp-done').innerText(), 'Demandé');
    assert.equal(await row9.locator('.grp-done').innerText(), 'Demandé');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres: a merged card reads « vue sur 2 sites »; same-site sources read « vue 2 fois »; one source, nothing', async () => {
  const docs = withApps({
    1: { sources: [{ num: 1, url: 'https://jobs.acme.fr/offres/pm' }, { num: 21, url: 'https://www.emploi-exemple.test/annonce/9' }] },
    2: { sources: [{ num: 2, url: 'https://jobs.borealis.test/a' }, { num: 22, url: 'https://jobs.borealis.test/b' }] },
  });
  const p = await open({ docs });
  try {
    await go(p, 'offres');
    await chip(p, 'Prêtes').click();
    const meta = await p.page.locator('.offer[data-num="1"] .offer-meta').innerText();
    assert.match(meta, /vue sur 2 sites/);
    await chip(p, 'Envoyées').click();
    assert.match(await p.page.locator('.offer[data-num="2"] .offer-meta').innerText(), /vue 2 fois/);
    assert.doesNotMatch(await p.page.locator('.offer[data-num="3"] .offer-meta').innerText(), /vue (sur|\d)/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Offres: no empty chip and no empty group; À décider counts like Accueil; only groups when nothing is kept', async () => {
  // dashboardDocs: À décider 1, 8, 13 (Accueil says 3); Prêtes 1, 11; Envoyées 2, 4, 5, 6, 10, 12; one to check, one set aside
  const p = await open({ docs: dashboardDocs() });
  try {
    await go(p, 'offres');
    assert.deepEqual(await chipTexts(p), ['À décider 3', 'Prêtes 2', 'Envoyées 6', 'À évaluer 3']);
    assert.equal(await p.page.locator('.fchip-n', { hasText: /^0$/ }).count(), 0);
    assert.equal(await p.page.locator('#grp-verifier-btn').innerText(), 'À vérifier (1)');
    assert.match(await p.page.locator('#grp-ecartees-btn').innerText(), /^Écartées \(3\)/); // 9 and the two of the triage
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // nothing to check, nothing set aside, nothing to evaluate: neither group, no « À évaluer »
  const none = withApps({ 8: { status: 'Applied' } }, []);
  for (const k of Object.keys(none)) if (k.startsWith('snapshot/ecartees_triage-')) none[k].items = [];
  const q = await open({ docs: none });
  try {
    await go(q, 'offres');
    assert.deepEqual(await q.page.locator('.fchip').evaluateAll((l) => l.map((b) => b.dataset.chip)), ['decider', 'pretes', 'envoyees']);
    assert.equal(await q.page.locator('#grp-verifier, #grp-ecartees, #grp-verifier-btn, #grp-ecartees-btn').count(), 0);
    assert.doesNotMatch(await q.page.locator(body('offres')).innerText(), /À vérifier|Écartées/);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
  // every evaluated row set aside, nothing sent, nothing to evaluate: no chip, no toolbar; the groups only
  const only = withApps(Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, { status: 'Evaluated', tri: { verdict: 'ecarte', raison: 'Autre métier : support', par_candidat: false, at: SORT_AT } }])), []);
  const r = await open({ docs: only });
  try {
    await go(r, 'offres');
    assert.equal(await r.page.locator('.fchip, .toolbar, .offers').count(), 0);
    assert.match(await r.page.locator('#grp-ecartees-btn').innerText(), /^Écartées \(10\)/);
    assert.equal(await r.page.locator(`${body('offres')} .empty`).count(), 0);
    assert.deepEqual(r.errors, []);
  } finally { await r.close(); }
});

test('Offres: an offer query (CapUI.intent.offerQuery) opens the group that holds the row', async () => {
  const p = await open({ docs: sortDocs(), device: { width: 390, height: 844 } });
  try {
    await go(p, 'offres');
    await p.page.evaluate(() => { CapUI.intent.offerQuery = 'Kilo Exemple'; CapApp.show('offres'); });
    await p.page.waitForFunction(() => document.querySelector('#grp-ecartees-btn')?.getAttribute('aria-expanded') === 'true');
    const kilo = grpRow(p, 'ecartees', '[data-url="https://jobs.kilo-exemple.test/offre/12"]');
    assert.ok(await kilo.isVisible());
    assert.ok(await kilo.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), 'scrolled into view');
    assert.equal(await p.page.locator('#offer-filter').inputValue(), 'Kilo Exemple');
    assert.equal(await p.page.evaluate(() => CapUI.intent.offerQuery), undefined);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Sheet « Lieu de travail »: right after the head, commune « ville seulement », an encoded Google Maps link; hostile commune as text; none without a commune', async () => {
  const hostile = 'Saint-Éloi & <img src=x onerror=alert(1)> "Nord"';
  const p = await open({ docs: withApps({ 1: { commune: 'Bourg-Exemple' }, 3: { commune: hostile }, 2: { commune: null } }) });
  try {
    let dlg = await openSheetRaw(p, 1);
    assert.deepEqual(await dlg.locator('.detail-main > .fiche-block:not([hidden])').evaluateAll((l) => l.map((b) => b.dataset.block)).then((b) => b.slice(0, 2)), ['head', 'lieu']);
    const lieu = dlg.locator('[data-block=lieu]');
    assert.equal(await lieu.locator('summary').innerText(), 'Lieu de travail');
    assert.equal(await lieu.evaluate((d) => d.open), true);
    assert.equal(await lieu.locator('.lieu-commune').innerText(), 'Bourg-Exemple');
    assert.match(await lieu.innerText(), /ville seulement/);
    assert.doesNotMatch(await lieu.innerText(), /\bkm\b/); // no distance in delivery 1
    const maps = lieu.getByRole('link', { name: 'Voir dans Google Maps' });
    assert.equal(await maps.getAttribute('href'), 'https://www.google.com/maps/search/?api=1&query=Bourg-Exemple');
    assert.equal(await maps.getAttribute('target'), '_blank');
    assert.match(await maps.getAttribute('rel'), /noopener/);
    await p.page.keyboard.press('Escape');
    dlg = await openSheetRaw(p, 3);
    const l3 = dlg.locator('[data-block=lieu]');
    assert.equal(await l3.locator('.lieu-commune').innerText(), hostile);
    assert.equal(await dlg.locator('img').count(), 0);
    assert.equal(await l3.getByRole('link', { name: 'Voir dans Google Maps' }).getAttribute('href'),
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(hostile)}`);
    await p.page.keyboard.press('Escape');
    dlg = await openSheetRaw(p, 2);
    assert.equal(await dlg.locator('[data-block=lieu]').count(), 0);
    assert.doesNotMatch(await dlg.innerText(), /Lieu de travail|Google Maps/);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

for (const width of [360, 430]) {
  test(`Offres groups at ${width}px: no horizontal overflow, every control at least 44px tall, groups open`, async () => {
    const p = await open({ docs: sortDocs(), device: { width, height: 900 }, reducedMotion: true });
    try {
      await go(p, 'offres');
      await p.page.locator('#grp-verifier-btn').click();
      await p.page.locator('#grp-ecartees-btn').click();
      const r = await p.page.evaluate(overflowScan);
      assert.ok(r.sw <= r.W, `scrollWidth ${r.sw} > ${r.W}`);
      assert.deepEqual(r.bad, []);
      assert.deepEqual(await p.page.evaluate(tooSmall, body('offres')), []);
      assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('Application sheet: status request -> pending doc + pending badge in the sheet', async () => {
  const p = await open();
  try {
    await go(p, 'offres');
    await p.page.evaluate(() => CapApp.openApp(3));
    const dlg = p.page.locator('.dlg[role=dialog][aria-modal=true]');
    await dlg.waitFor();
    await p.page.evaluate(() => { const d = document.querySelector('#app-detail .suivi-other'); if (d) d.open = true; });
    assert.match(await dlg.innerText(), /Cobalt SAS/);
    const options = await dlg.locator('#detail-status option').evaluateAll((os) => os.map((o) => o.value));
    assert.deepEqual(options, ['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP']);
    await dlg.locator('#detail-status').selectOption('Interview');
    await dlg.locator('#detail-status-send').click();
    await p.page.waitForFunction(() => Object.entries(window.__fake.db.docs).some(([k, v]) => k.startsWith('requests/') && v.ref === 3 && v.from_status === 'Applied' && v.to_status === 'Interview' && v.state === 'pending' && v.type === 'status'));
    await p.page.waitForFunction(() => /En attente de synchronisation/.test(document.querySelector('#app-detail')?.textContent || ''));
    assert.match(await dlg.innerText(), /En attente de synchronisation/);
    // a second request on the same row chains on the pending one; asking for the pending target again is refused
    await dlg.locator('#detail-status').selectOption('Interview');
    await dlg.locator('#detail-status-send').click();
    assert.match(await dlg.locator('#err-status').innerText(), /déjà/);
    // note: typed with a Return, sent as one line; the counter starts over
    await dlg.locator('#detail-note').fill('Relancer après');
    await dlg.locator('#detail-note').press('Enter');
    await dlg.locator('#detail-note').pressSequentially('le salon');
    assert.match(await dlg.locator('#note-left').innerText(), /restants/);
    await dlg.locator('#detail-note-send').click();
    await p.page.waitForFunction(() => Object.values(window.__fake.db.docs).some((v) => v.type === 'note' && v.ref === 3 && v.note === 'Relancer après le salon'));
    await p.page.waitForFunction(() => document.querySelector('#detail-note').value === '' && document.querySelector('#note-left').textContent === '500 caractères au plus');
    assert.equal(await dlg.locator('#err-note').isVisible(), false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('empty database: every screen shows its French empty state, no console error', async () => {
  const p = await open({ docs: {} });
  try {
    const expect = { aujourdhui: /Rien à afficher/, offres: /Aucune offre/, candidatures: /Aucune candidature/, documents: /Aucun document/ };
    for (const s of EVERY) {
      await go(p, s, 'gate-empty');
      const e = p.page.locator(`${body(s)} .empty`);
      assert.ok(await e.isVisible(), s);
      assert.match(await e.innerText(), expect[s]);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('reduced motion (prefs): no running animations after render', async () => {
  const docs = { ...DOCS, 'settings/prefs': { weekly_goal: 3, accent: 'corail', reduced_motion: true } };
  const p = await open({ docs });
  try {
    await go(p, 'aujourdhui');
    await p.page.waitForFunction(() => document.documentElement.dataset.motion === 'reduce');
    await go(p, 'offres');
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
  } finally { await p.close(); }
});

// No horizontal overflow at 4 widths x 3 theme modes; one screenshot per screen (outside the repo).
const overflowScan = () => {
  const W = document.documentElement.clientWidth;
  const clipped = (n) => { for (; n && n !== document.body; n = n.parentElement) { const r = n.getBoundingClientRect(); if (r.width <= 1 || r.height <= 1) return true; } return false; };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const sc = el.closest('.scroll');
    if (sc && sc !== el) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const name = `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}#${el.id}`;
    if (r.right > W + 1 || r.left < -1) bad.push(`${name} [${Math.round(r.left)}, ${Math.round(r.right)}]`);
    // content wider than its own box (global min-width:0 lets nowrap children shrink below their text)
    // (.scroll containers scroll on purpose; visually-hidden boxes, e.g. .sr-only or the phone table header, are 1px wide;
    // a one-line text cut with an ellipsis, e.g. an Offres reason, is cut on purpose)
    else if (!el.closest('.scroll, .sr-only, .backdrop') && !clipped(el) && getComputedStyle(el).textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) bad.push(`${name} content ${el.scrollWidth} > box ${el.clientWidth}`);
  }
  return { sw: document.documentElement.scrollWidth, W, bad: bad.slice(0, 6) };
};
for (const width of [360, 430, 720, 1440]) {
  for (const theme of ['light', 'dark', undefined]) {
    test(`layout ${width}px theme=${theme ?? 'none'}: no horizontal overflow, screenshots`, async () => {
      const p = await open({ device: { width, height: 900 }, theme, reducedMotion: true });
      try {
        for (const s of EVERY) {
          await go(p, s);
          await p.page.waitForTimeout(30);
          const r = await p.page.evaluate(overflowScan);
          assert.ok(r.sw <= r.W, `${s}: scrollWidth ${r.sw} > ${r.W}`);
          assert.deepEqual(r.bad, [], `${s}: elements past the right edge`);
          await p.page.screenshot({ path: join(SHOTS, `${s}-${width}-${theme ?? 'auto'}.png`), fullPage: true });
        }
        assert.deepEqual(p.errors, []);
      } finally { await p.close(); }
    });
  }
}

const tooSmall = (sel) => [...document.querySelectorAll(`${sel} :is(button, a[href], summary, select, input, textarea)`)]
  .map((el) => ({ el, r: el.getBoundingClientRect() }))
  .filter(({ r }) => r.width > 0 && r.height > 0 && r.height < 44)
  .map(({ el, r }) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.textContent.trim().slice(0, 20)}" ${Math.round(r.height)}px`);

// Binding rule: every interactive control in a screen has a hit area >= 44px tall (430px phone).
// No inline text links inside paragraphs exist in these screens, so nothing is excluded.
test('touch targets: buttons, links, summaries and fields in screens are >= 44px tall at 430px', async () => {
  const p = await open({ device: { width: 430, height: 900 }, reducedMotion: true });
  try {
    for (const s of EVERY) {
      await go(p, s);
      assert.deepEqual(await p.page.evaluate(tooSmall, body(s)), [], s);
    }
    assert.deepEqual(await p.page.evaluate(tooSmall, '#nav'), [], 'tab bar');
  } finally { await p.close(); }
});


// ---- CV viewer in the detail sheet: the PNG pages (/_blob/<asset id>) shown in the page, never a PDF link ----
// The frame refuses same-origin links in a new tab, downloads, <object>/<embed> and window.open: only <img> works.
const PAGES = ['/_blob/0123456789abcdef0123456789abcd01', '/_blob/0123456789abcdef0123456789abcd02']; // fixture app 1
const NOTE = 'Le PDF n\'est pas téléchargeable depuis le tableau de bord : demandez-le à Claude dans la session.';
const MISSING = 'Page indisponible. Elle sera rétablie à la prochaine synchronisation.';
const STALE = 'Ce CV a été modifié depuis son envoi sur le tableau de bord.';

// A tiny white A4-shaped PNG (124x175), built here so no binary fixture lives in the repo.
function tinyPng(w = 124, h = 175) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0xff)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = tinyPng();

// A minimal PDF body for the /_blob/ PDFs (the CV and the letter a download fetches).
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const CV_URL = '/_blob/0123456789abcdef0123456789abcdef'; // fixture app 1's cv_url
const LETTER_URL = '/_blob/0123456789abcdef0123456789abcd10';
const LETTER_PAGES = ['/_blob/0123456789abcdef0123456789abcd11'];

// Serves /_blob/<id> as the platform would for an uploaded PNG (the PDFs above as PDF); ids in `missing` answer 404.
async function openCv(opts = {}) {
  const { missing = [], ...rest } = opts;
  const p = await open(rest);
  p.blobs = [];
  await p.context.route(/\/_blob\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    p.blobs.push(path);
    if (missing.includes(path)) return route.fulfill({ status: 404, body: 'not found' });
    if (path === CV_URL || path === LETTER_URL) return route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF });
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
  return p;
}
const withApp = (num, patch) => {
  const docs = structuredClone(DOCS);
  for (const [k, v] of Object.entries(docs)) if (k.startsWith('snapshot/apps-')) for (const a of v.items) if (a.num === num) Object.assign(a, patch);
  return docs;
};
async function openSheetRaw(p, num) {
  await go(p, 'offres');
  await p.page.evaluate((n) => CapApp.openApp(n), num);
  const dlg = p.page.locator('.dlg[role=dialog][aria-modal=true]');
  await dlg.waitFor();
  return dlg;
}
// the status and note forms sit under « Autre changement » (closed by default): the helper opens it
async function openSheet(p, num) {
  const dlg = await openSheetRaw(p, num);
  await p.page.evaluate(() => { const d = document.querySelector('#app-detail .suivi-other'); if (d) d.open = true; });
  return dlg;
}
async function openViewer(p, num) {
  const dlg = await openSheet(p, num);
  await dlg.locator('button.cv-open').click();
  await dlg.locator('.cv-view').waitFor();
  return dlg;
}
const loaded = (p) => p.page.waitForFunction(() => { const i = document.querySelector('.cv-view img'); return i && i.complete && i.naturalWidth > 0; });
// Only the « Failed to load resource » line a 404 image logs is expected; anything else is a real error.
const realErrors = (p) => p.errors.filter((e) => !/Failed to load resource/.test(e));

test('CV viewer: « Voir le CV » only when pages exist; no PDF link, no new tab', async () => {
  const p = await openCv({ device: { width: 430, height: 900 }, reducedMotion: true });
  try {
    let dlg = await openSheet(p, 3);
    assert.equal(await dlg.locator('button.cv-open').count(), 0);
    await p.page.keyboard.press('Escape');
    dlg = await openSheet(p, 1);
    const btn = dlg.locator('button.cv-open');
    assert.equal(await btn.count(), 1);
    assert.equal((await btn.innerText()).trim(), 'Voir le CV');
    assert.match(await btn.getAttribute('class'), /\bbtn btn-soft\b/);
    assert.equal(await btn.locator('svg').count(), 1);
    assert.ok((await btn.boundingBox()).height >= 44);
    assert.equal(await p.page.locator('a[href*="_blob"], a.cv-link, a[download], object, embed').count(), 0);
    assert.equal(await dlg.locator('.cv-stale').count(), 0);
    assert.equal(await dlg.locator('img').count(), 0, 'no page image is fetched before the viewer opens');
    assert.deepEqual(p.blobs, []);
    assert.deepEqual(await p.page.evaluate(tooSmall, '.dlg'), []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('CV viewer: opens in the sheet with one lazy image per page, exact /_blob/ src, note, focus on Retour', async () => {
  const p = await openCv({ device: { width: 430, height: 932 }, reducedMotion: true });
  try {
    const dlg = await openViewer(p, 1);
    const imgs = dlg.locator('.cv-view img');
    assert.equal(await imgs.count(), 2);
    for (let i = 0; i < 2; i++) {
      const img = imgs.nth(i);
      assert.equal(await img.getAttribute('src'), PAGES[i]);
      assert.equal(await img.getAttribute('alt'), `CV — page ${i + 1} sur 2`);
      assert.equal(await img.getAttribute('loading'), 'lazy');
      assert.equal(await img.getAttribute('decoding'), 'async');
    }
    assert.equal(await dlg.locator('.detail-main').isVisible(), false);
    assert.equal(await dlg.locator('#form-note').isVisible(), false);
    assert.equal((await dlg.locator('.cv-note').innerText()).trim(), NOTE);
    assert.equal(await dlg.locator('.cv-stale').isVisible(), false);
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('cv-back')), true);
    assert.equal((await dlg.locator('.cv-back').innerText()).trim(), '← Retour');
    assert.match(await p.page.locator('.dlg-title').innerText(), /^CV/);
    await loaded(p);
    // full-height sheet on the phone; every image as wide as the viewer, inside the screen
    const panel = await dlg.locator('.dlg-panel').boundingBox();
    assert.ok(panel.height >= 932 - 2 && panel.y <= 1, `panel ${JSON.stringify(panel)}`);
    const first = await imgs.nth(0).boundingBox();
    const box = await dlg.locator('.cv-pages').boundingBox();
    assert.ok(first.x >= 0 && first.x + first.width <= 430, `img ${JSON.stringify(first)}`);
    assert.ok(Math.abs(first.width - box.width) <= 1, `img ${first.width} vs viewer ${box.width}`);
    assert.ok(first.width >= 380, `img only ${first.width}px wide`);
    assert.ok(first.height > first.width * 1.3, 'A4 portrait aspect');
    assert.equal(await imgs.nth(0).evaluate((i) => getComputedStyle(i).backgroundColor), 'rgb(255, 255, 255)');
    assert.notEqual(await imgs.nth(0).evaluate((i) => getComputedStyle(i).boxShadow), 'none');
    const r = await p.page.evaluate(overflowScan);
    assert.ok(r.sw <= r.W, `scrollWidth ${r.sw} > ${r.W}`);
    assert.deepEqual(r.bad, []);
    assert.deepEqual(await p.page.evaluate(tooSmall, '.dlg'), []);
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0, 'no animation under reduced motion');
    assert.ok(p.blobs.every((b) => PAGES.includes(b)));
    await p.page.screenshot({ path: join(SHOTS, 'cv-viewer-430.png') });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('CV viewer: Retour restores the detail (focus on « Voir le CV »), Escape goes back then closes, × closes', async () => {
  const p = await openCv({ device: { width: 1440, height: 900 }, reducedMotion: true });
  try {
    let dlg = await openViewer(p, 1);
    await dlg.locator('#detail-note').evaluate((t) => { t.value = 'brouillon'; }); // hidden but kept
    await dlg.locator('.cv-back').click();
    assert.equal(await dlg.locator('.cv-view').isVisible(), false);
    assert.equal(await dlg.locator('.detail-main').isVisible(), true);
    assert.equal(await dlg.locator('#detail-note').inputValue(), 'brouillon');
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('cv-open')), true);
    assert.equal((await p.page.locator('.dlg-title').innerText()).trim(), 'Acme');
    // Escape in the viewer: back to the detail, the sheet stays open; Escape again closes it
    await dlg.locator('button.cv-open').click();
    await dlg.locator('.cv-view').waitFor();
    await p.page.keyboard.press('Escape');
    assert.equal(await p.page.locator('.dlg').count(), 1);
    assert.equal(await dlg.locator('.detail-main').isVisible(), true);
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('cv-open')), true);
    await p.page.keyboard.press('Escape');
    assert.equal(await p.page.locator('.dlg').count(), 0);
    // × from the viewer closes the whole sheet
    dlg = await openViewer(p, 1);
    await dlg.locator('.dlg-head [data-dlg-close]').click();
    assert.equal(await p.page.locator('.dlg').count(), 0);
    // reopening starts on the detail, not the viewer
    dlg = await openSheet(p, 1);
    assert.equal(await dlg.locator('.detail-main').isVisible(), true);
    assert.equal(await dlg.locator('.cv-view').count(), 0);
    // Tab stays inside the sheet while the viewer is open
    await dlg.locator('button.cv-open').click();
    for (let i = 0; i < 6; i++) {
      await p.page.keyboard.press('Tab');
      assert.equal(await p.page.evaluate(() => !!document.activeElement?.closest('.dlg') && !document.activeElement.closest('.detail-main')), true);
    }
    // PC: a wider panel than the detail sheet, images fit it
    await loaded(p);
    const img = await dlg.locator('.cv-view img').first().boundingBox();
    assert.ok(img.width >= 700 && img.x >= 0 && img.x + img.width <= 1440, `img ${JSON.stringify(img)}`);
    await p.page.screenshot({ path: join(SHOTS, 'cv-viewer-1440.png') });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('CV viewer: hostile or malformed cv_pages are never rendered as an image source', async () => {
  const bads = ['javascript:alert(1)', 'https://evil.example/x.png', '/_blob/../x', '/_blob/short', `${PAGES[0]}?x=1`, ` ${PAGES[0]}`,
    `//evil.example${PAGES[0]}`, `${PAGES[0]}/`, `${PAGES[0]}"onerror="alert(1)`, `/_blob/${'a'.repeat(129)}`, 'data:image/png;base64,AAAA', 42, null, { src: PAGES[0] }];
  for (const pages of [bads, PAGES[0], { 0: PAGES[0] }, null]) {
    const p = await openCv({ docs: withApp(1, { cv_pages: pages, cv_stale: true }) });
    try {
      const dlg = await openSheet(p, 1);
      assert.equal(await dlg.locator('button.cv-open').count(), 0, JSON.stringify(pages));
      assert.equal(await dlg.locator('.cv-stale').count(), 0);
      assert.equal(await p.page.locator('img, a[href*="_blob"], a[href^="javascript"], [src*="evil"]').count(), 0);
      assert.deepEqual(p.dialogs, []);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
  // mixed: only the valid entry is shown, and the count follows it; at most 6 pages
  const many = Array.from({ length: 8 }, (_, i) => `/_blob/0123456789abcdef0123456789abcd${String(i).padStart(2, '0')}`);
  for (const [pages, want] of [[[...bads, PAGES[1]], [PAGES[1]]], [many, many.slice(0, 6)]]) {
    const p = await openCv({ docs: withApp(1, { cv_pages: pages }) });
    try {
      const dlg = await openViewer(p, 1);
      const srcs = await dlg.locator('.cv-view img').evaluateAll((l) => l.map((i) => i.getAttribute('src')));
      assert.deepEqual(srcs, want);
      assert.equal(await dlg.locator('.cv-view img').last().getAttribute('alt'), `CV — page ${want.length} sur ${want.length}`);
      assert.equal(await p.page.locator('img').count(), want.length);
      assert.deepEqual(p.dialogs, []);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('CV viewer: a stale CV shows the note in the detail and the viewer; no overflow at 360px', async () => {
  const p = await openCv({ device: { width: 360, height: 800 }, reducedMotion: true, docs: withApp(1, { cv_stale: true }) });
  try {
    const dlg = await openSheet(p, 1);
    assert.equal((await dlg.locator('.detail-main .cv-stale').innerText()).trim(), STALE);
    await dlg.locator('button.cv-open').click();
    assert.equal((await dlg.locator('.cv-view .cv-stale').innerText()).trim(), STALE);
    await loaded(p);
    const img = await dlg.locator('.cv-view img').first().boundingBox();
    assert.ok(img.x >= 0 && img.x + img.width <= 360, `img ${JSON.stringify(img)}`);
    const r = await p.page.evaluate(overflowScan);
    assert.ok(r.sw <= r.W, `scrollWidth ${r.sw} > ${r.W}`);
    assert.deepEqual(r.bad, []);
    assert.equal(await dlg.locator('.dlg-panel').evaluate((e) => e.scrollWidth <= e.clientWidth), true);
    await p.page.screenshot({ path: join(SHOTS, 'cv-viewer-360.png') });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('CV viewer: a page that fails to load is replaced by a French message, no broken image', async () => {
  const p = await openCv({ device: { width: 430, height: 932 }, reducedMotion: true, missing: [PAGES[1]] });
  try {
    const dlg = await openViewer(p, 1);
    await dlg.locator('.cv-page').nth(1).scrollIntoViewIfNeeded();
    await p.page.waitForFunction(() => document.querySelectorAll('.cv-view .cv-missing').length === 1);
    assert.equal((await dlg.locator('.cv-missing').innerText()).trim(), MISSING);
    assert.deepEqual(await dlg.locator('.cv-view img').evaluateAll((l) => l.map((i) => i.getAttribute('src'))), [PAGES[0]]);
    assert.equal(await dlg.locator('.cv-page').count(), 2, 'the page keeps its place in the stack');
    assert.ok(p.blobs.includes(PAGES[1]));
    assert.deepEqual(realErrors(p), []);
  } finally { await p.close(); }
});

// ---- Task 5: the « Espace CV » of a prepared dossier (apps[i].dossier) ----
const HOSTILE = '<img src=x onerror=alert(1)>';
const dossierOf = (num) => Object.entries(DOCS).filter(([k]) => k.startsWith('snapshot/apps-')).flatMap(([, v]) => v.items).find((a) => a.num === num).dossier;
// app 1's dossier (strategy, message, letter to complete) with a letter ready to view and download, plus `patch`
const withDossier = (num, patch = {}, appPatch = {}) => withApp(num, { ...appPatch, dossier: { ...(dossierOf(num) || dossierOf(1)), letter_url: LETTER_URL, letter_pages: LETTER_PAGES, ...patch } });
// navigator.clipboard stand-in: records the text; rejects while window.__clipFail is true
function clipboardStub() {
  window.__copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { if (window.__clipFail) throw new DOMException('denied', 'NotAllowedError'); window.__copied.push(t); } } });
}
const requests = (p) => p.page.evaluate(() => Object.entries(window.__fake.db.docs).filter(([k]) => k.startsWith('requests/')).map(([, v]) => v));
const toastText = (p, re) => p.page.waitForFunction((src) => [...document.querySelectorAll('#toasts .toast')].some((t) => new RegExp(src).test(t.textContent)), re.source);
const sectionOrder = () => {
  const keys = { '#validate-btn': 'valider', '#form-retouche': 'retouche', '#refuse-btn': 'refuser', '.strat': 'strategie', '.cv-open': 'voir-cv', '.letter-open': 'voir-lettre',
    '[data-dl=cv]': 'dl-cv', '[data-dl=letter]': 'dl-lettre', '.msg-copy': 'copier', '#form-why': 'pourquoi' };
  const sec = document.querySelector('#app-detail .detail-main');
  return [...sec.querySelectorAll(Object.keys(keys).join(', '))].map((n) => keys[Object.keys(keys).find((k) => n.matches(k))]);
};

test('Sheet: decision (validate, retouche, refusal) then documents (strategy, viewers, downloads, message, why), in this order; absent without a dossier', async () => {
  const p = await openCv({ docs: withDossier(1), downloads: { mode: 'ok' }, init: clipboardStub });
  try {
    let dlg = await openSheet(p, 3);
    assert.equal(await dlg.locator('.cv-space, [data-block=decision], [data-block=documents]').count(), 0, 'no dossier, no Décision and no Documents');
    await p.page.keyboard.press('Escape');
    dlg = await openSheet(p, 1);
    const sec = dlg.locator('.cv-space');
    assert.deepEqual(await dlg.locator('[data-block]:not([hidden]) > summary').allInnerTexts(), ['Offre', 'Lieu de travail', 'Décision', 'Documents', 'Kit de copier-coller', 'Recruteur', 'Suivi']);
    await sec.locator('[data-dl=cv]').waitFor();
    assert.deepEqual(await p.page.evaluate(sectionOrder), ['valider', 'retouche', 'refuser', 'strategie', 'voir-cv', 'voir-lettre', 'dl-cv', 'dl-lettre', 'copier', 'pourquoi']);
    // the strategy card: title, angle, proof with its source, kept keywords, dropped keywords with the reason, gaps
    const strat = await sec.locator('.strat').innerText();
    for (const t of ['Product Manager', 'Chef de produit qui relie les besoins des clients', 'Lancement d\'une application interne utilisée par trois équipes',
      'Source : cv.md › expérience la plus récente', 'roadmap', 'discovery', 'SAFe', 'absent de cv.md', 'Anglais courant', 'non revendiqué, niveau indiqué tel quel']) assert.ok(strat.includes(t), t);
    assert.deepEqual(await sec.locator('.kw .chip').allInnerTexts(), ['roadmap', 'discovery']);
    assert.equal((await sec.locator('[data-dl=cv]').innerText()).trim(), 'Télécharger le CV (PDF)');
    assert.equal((await sec.locator('[data-dl=letter]').innerText()).trim(), 'Télécharger la lettre (PDF)');
    assert.equal((await sec.locator('.msg-text').innerText()).trim(), 'Bonjour, je vous propose ma candidature au poste de chef de produit.');
    assert.equal((await sec.locator('label[for=detail-why]').innerText()).trim(), 'Pourquoi cette entreprise ?');
    assert.equal((await dlg.locator('label[for=detail-retouche]').innerText()).trim(), 'Demander une retouche');
    assert.equal((await dlg.locator('#refuse-btn').innerText()).trim(), 'Refuser l\'offre');
    assert.equal((await dlg.locator('[data-block=head] .dossier-badge').innerText()).trim(), 'Prête');
    assert.equal(await dlg.locator('.detail-links:not(.cv-viewers) .cv-open').count(), 0, '« Voir le CV » only once, in the Documents');
    assert.equal(await p.page.locator('a[href*="_blob"], a[download], object, embed').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no letter pages, a letter already written: no « Voir la lettre », no « Pourquoi cette entreprise ? »
  const q = await openCv({ docs: withDossier(1, { letter_pages: [], letter_url: null, letter_state: 'prete', has_why: true }), downloads: { mode: 'ok' } });
  try {
    const dlg = await openSheet(q, 1);
    await dlg.locator('[data-dl=cv]').waitFor();
    assert.deepEqual(await q.page.evaluate(sectionOrder), ['valider', 'retouche', 'refuser', 'strategie', 'voir-cv', 'dl-cv', 'copier']);
  } finally { await q.close(); }
  // a letter to complete but the why already given: no question either
  const r = await openCv({ docs: withDossier(1, { has_why: true }) });
  try {
    const dlg = await openSheet(r, 1);
    assert.equal(await dlg.locator('#form-why').count(), 0);
    assert.equal(await dlg.locator('.dl-btn').count(), 0, 'downloads unavailable (use(\'downloads\') is null): no download button');
  } finally { await r.close(); }
});

test('Espace CV: a « Pourquoi » answer drafted by Claude is shown as such, with a form to replace it', async () => {
  const p = await openCv({ docs: withDossier(1, { letter_state: 'prete', has_why: true, why_draft: 'Leur offre <b>large</b> me plaît.' }) });
  try {
    const dlg = await openSheet(p, 1);
    const box = dlg.locator('#why-draft');
    assert.match(await box.innerText(), /rédigée par Claude/);
    assert.match(await box.innerText(), /Leur offre <b>large<\/b> me plaît\./, 'the draft renders as text');
    assert.equal(await dlg.locator('#form-why').count(), 1, 'the candidate can replace it');
    assert.match(await dlg.locator('label[for="detail-why"]').innerText(), /Remplacer/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // the candidate's own answer: no draft box, no form
  const q = await openCv({ docs: withDossier(1, { letter_state: 'prete', has_why: true, why_draft: null }) });
  try {
    const dlg = await openSheet(q, 1);
    assert.equal(await dlg.locator('#why-draft').count(), 0);
    assert.equal(await dlg.locator('#form-why').count(), 0);
  } finally { await q.close(); }
});

test('Espace CV: hostile dossier values render as text, never as markup', async () => {
  const strategy = { titre_cv: HOSTILE, angle: HOSTILE, lettre_angle: null, preuves: [{ texte: HOSTILE, source: HOSTILE }], mots_cles_repris: [HOSTILE],
    mots_cles_ecartes: [{ mot: HOSTILE, raison: HOSTILE }], ecarts: [{ exigence: HOSTILE, traitement: HOSTILE }] };
  const docs = withDossier(1, { state: 'a_verifier', strategy, message: HOSTILE, check_reasons: [HOSTILE], letter_url: 'javascript:alert(1)', letter_pages: ['javascript:alert(1)', 'https://evil.example/p.png'] });
  const p = await openCv({ docs, downloads: { mode: 'ok' } });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('[data-dl=cv]').waitFor();
    assert.equal((await dlg.locator('[data-block=head] .dossier-badge').innerText()).trim(), 'À vérifier');
    assert.equal(await p.page.locator('img').count(), 0);
    assert.equal(await dlg.locator('.letter-open, [data-dl=letter]').count(), 0, 'a hostile letter url/pages are dropped');
    assert.ok((await dlg.innerText()).split(HOSTILE).length >= 10);
    assert.equal(await p.page.locator('a[href^="javascript"], [src*="evil"]').count(), 0);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Espace CV: the why answer becomes a why request (one line); the retouche a retouche request', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('#detail-why').fill('Leur produit');
    await dlg.locator('#detail-why').press('Enter');
    await dlg.locator('#detail-why').pressSequentially('sert les équipes terrain.');
    await dlg.locator('#why-send').click();
    await p.page.waitForFunction(() => Object.values(window.__fake.db.docs).some((v) => v.type === 'why' && v.ref === 1 && v.text === 'Leur produit sert les équipes terrain.' && v.state === 'pending'));
    await dlg.locator('#form-why .req-done').waitFor();
    assert.equal((await dlg.locator('#form-why').innerText()).trim(), 'Envoyé. Claude écrira la lettre à la prochaine session.');
    assert.equal(await dlg.locator('#detail-why').count(), 0);
    // an empty retouche is refused in the form, nothing is written
    await dlg.locator('#retouche-send').click();
    await dlg.locator('#err-retouche').waitFor();
    assert.match(await dlg.locator('#err-retouche').innerText(), /vide/);
    await dlg.locator('#detail-retouche').fill('Mettre la roadmap\nen avant');
    await dlg.locator('#retouche-send').click();
    await p.page.waitForFunction(() => Object.values(window.__fake.db.docs).some((v) => v.type === 'retouche' && v.ref === 1 && v.text === 'Mettre la roadmap en avant'));
    await dlg.locator('#form-retouche .req-done').waitFor();
    assert.equal((await dlg.locator('#form-retouche').innerText()).trim(), 'Envoyé. Claude fera la retouche à la prochaine session.');
    assert.deepEqual((await requests(p)).map((r) => r.type).sort(), ['retouche', 'why']);
    // the pending badge names them; reopening the sheet does not ask « Pourquoi » again while the answer is pending
    await p.page.waitForFunction(() => /pourquoi cette entreprise/.test(document.querySelector('#detail-pending')?.textContent || ''));
    await p.page.keyboard.press('Escape');
    const again = await openSheet(p, 1);
    assert.equal(await again.locator('#form-why').count(), 0);
    assert.match(await again.locator('.cv-space').innerText(), /Envoyé\. Claude écrira la lettre/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Espace CV: « Refuser cette offre » asks for confirmation in the sheet, then a status request to Discarded', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('#refuse-btn').click();
    assert.equal(await p.page.locator('.dlg').count(), 1, 'no second dialog');
    assert.equal(await dlg.locator('#refuse-btn').isVisible(), false);
    assert.equal((await dlg.locator('#refuse-confirm').innerText()).trim(), 'Confirmer le refus');
    assert.equal((await dlg.locator('#refuse-cancel').innerText()).trim(), 'Annuler');
    assert.deepEqual(await requests(p), [], 'nothing written before the confirmation');
    await dlg.locator('#refuse-cancel').click();
    assert.equal(await dlg.locator('#refuse-btn').isVisible(), true);
    assert.equal(await dlg.locator('#refuse-confirm').isVisible(), false);
    assert.equal(await p.page.evaluate(() => document.activeElement?.id), 'refuse-btn');
    await dlg.locator('#refuse-btn').click();
    await dlg.locator('#refuse-confirm').click();
    await p.page.waitForFunction(() => Object.values(window.__fake.db.docs).some((v) => v.type === 'status' && v.ref === 1 && v.from_status === 'Evaluated' && v.to_status === 'Discarded' && v.state === 'pending'));
    await dlg.locator('#refuse .req-done').waitFor();
    assert.equal((await requests(p)).length, 1);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Espace CV: downloads save a Blob as CV-<Entreprise>.pdf; declined says so; unavailable hides the buttons', async () => {
  const p = await openCv({ docs: withDossier(1), downloads: { mode: 'ok' } });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('[data-dl=cv]').click();
    await p.page.waitForFunction(() => window.__downloads.length === 1);
    await dlg.locator('[data-dl=letter]').click();
    await p.page.waitForFunction(() => window.__downloads.length === 2);
    const saved = await p.page.evaluate(() => window.__downloads);
    assert.deepEqual(saved.map((d) => [d.filename, d.blob, d.type, d.size]), [['CV-Acme.pdf', true, 'application/pdf', PDF.length], ['Lettre-Acme.pdf', true, 'application/pdf', PDF.length]]);
    assert.ok(p.blobs.includes(CV_URL) && p.blobs.includes(LETTER_URL));
    // the file name keeps only safe characters: accents stripped, other runs one hyphen, company at most 60 characters
    const names = await p.page.evaluate(() => [CapUI.pdfName('CV', 'Société Générale & Cie'), CapUI.pdfName('Lettre', '<img src=x onerror=alert(1)>'), CapUI.pdfName('CV', '***'), CapUI.pdfName('CV', 'A'.repeat(80))]);
    assert.deepEqual(names, ['CV-Societe-Generale-Cie.pdf', 'Lettre-img-src-x-onerror-alert-1.pdf', 'CV-candidature.pdf', `CV-${'A'.repeat(60)}.pdf`]);
    assert.equal(await p.page.evaluate(async () => { await CapUI.downloadAsset('/_blob/0123456789abcdef0123456789abcdef', '../x/é.exe'); return window.__downloads.at(-1).filename; }), 'x-e-exe.pdf');
    assert.equal(await p.page.evaluate(() => CapUI.downloadAsset('https://evil.example/x.pdf', 'x.pdf')), 'error');
    assert.equal(await p.page.evaluate(() => window.__downloads.length), 3, 'a url other than /_blob/<id> is never fetched nor saved');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  for (const [code, msg, kept] of [['declined', /^Téléchargement annulé\.$/, true], ['rate_limited', /^Un téléchargement est déjà en cours\.$/, true],
    ['too_large', /^Téléchargement impossible\.$/, true], ['host_unavailable', /^Téléchargement impossible ici : ouvrez le tableau de bord dans un navigateur\.$/, false],
    ['capability_disabled', /navigateur/, false]]) {
    const q = await openCv({ docs: withDossier(1), downloads: { mode: 'error', code } });
    try {
      const dlg = await openSheet(q, 1);
      await dlg.locator('[data-dl=cv]').click();
      await toastText(q, msg);
      if (kept) assert.equal(await dlg.locator('[data-dl=cv]').isVisible(), true, code);
      else await q.page.waitForFunction(() => document.querySelectorAll('.dl-btn').length === 0);
      assert.deepEqual(q.errors, [], code);
    } finally { await q.close(); }
  }
  const r = await openCv({ docs: withDossier(1) }); // use('downloads') -> null
  try {
    const dlg = await openSheet(r, 1);
    await dlg.locator('.msg-copy').waitFor();
    await r.page.waitForTimeout(50);
    assert.equal(await dlg.locator('.dl-btn, .cv-downloads').count(), 0);
    assert.equal(await r.page.evaluate(() => CapUI.downloadAsset('/_blob/0123456789abcdef0123456789abcdef', 'CV-Acme.pdf')), 'unavailable');
  } finally { await r.close(); }
});

test('Espace CV: « Copier » writes the message to the clipboard; a refusal asks to select the text', async () => {
  const p = await openCv({ docs: withDossier(1), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('.msg-copy').click();
    await p.page.waitForFunction(() => window.__copied.length === 1);
    assert.deepEqual(await p.page.evaluate(() => window.__copied), ['Bonjour, je vous propose ma candidature au poste de chef de produit.']);
    assert.equal(await dlg.locator('#err-copy').isVisible(), false);
    await p.page.evaluate(() => { window.__clipFail = true; });
    await dlg.locator('.msg-copy').click();
    await dlg.locator('#err-copy').waitFor();
    assert.equal((await dlg.locator('#err-copy').innerText()).trim(), 'Copie impossible : sélectionnez le texte.');
    assert.equal(await p.page.evaluate(() => getSelection().toString()), 'Bonjour, je vous propose ma candidature au poste de chef de produit.');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Espace CV: a strategy-less dossier shows its check reasons and no strategy card', async () => {
  const docs = withApp(3, { dossier: { ...dossierOf(1), state: 'a_refaire', retouche_pending: true } });
  const p = await open({ docs });
  try {
    // the strategy-less dossier (6) shows its check reasons, no strategy card
    const dlg = await openSheet(p, 6);
    assert.equal(await dlg.locator('.strat').count(), 0);
    assert.match(await dlg.locator('.check-reasons').innerText(), /mot-clé absent : roadmap/);
  } finally { await p.close(); }
});

test('Espace CV: « Voir la lettre » opens the letter pages in the sheet; Retour goes back to it', async () => {
  const p = await openCv({ docs: withDossier(1, { letter_stale: true }), device: { width: 430, height: 932 }, reducedMotion: true });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('.letter-open').click();
    const view = dlg.locator('.cv-view[data-view=letter]');
    await view.waitFor();
    assert.deepEqual(await view.locator('img').evaluateAll((l) => l.map((i) => [i.getAttribute('src'), i.getAttribute('alt')])), [[LETTER_PAGES[0], 'Lettre — page 1 sur 1']]);
    assert.match(await p.page.locator('.dlg-title').innerText(), /^Lettre — Acme/);
    assert.match(await view.innerText(), /Cette lettre a été modifiée/);
    assert.equal(await dlg.locator('.detail-main').isVisible(), false);
    await p.page.keyboard.press('Escape');
    assert.equal(await dlg.locator('.detail-main').isVisible(), true);
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('letter-open')), true);
    // then the CV viewer still works, each viewer keeps its own pages
    await dlg.locator('.cv-open').click();
    await dlg.locator('.cv-view[data-view=cv]').waitFor();
    assert.equal(await dlg.locator('.cv-view[data-view=letter]').isVisible(), false);
    assert.deepEqual(await dlg.locator('.cv-view[data-view=cv] img').evaluateAll((l) => l.map((i) => i.getAttribute('src'))), PAGES);
    await dlg.locator('.cv-view[data-view=cv] .cv-back').click();
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('cv-open')), true);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

for (const width of [360, 430]) {
  test(`Espace CV at ${width}px: no horizontal overflow, every control at least 44px tall`, async () => {
    const p = await openCv({ docs: withDossier(1), downloads: { mode: 'ok' }, device: { width, height: 900 }, reducedMotion: true, init: clipboardStub });
    try {
      const dlg = await openSheet(p, 1);
      await dlg.locator('[data-dl=letter]').waitFor();
      const check = async (label) => {
        const r = await p.page.evaluate(overflowScan);
        assert.ok(r.sw <= r.W, `${label}: scrollWidth ${r.sw} > ${r.W}`);
        assert.deepEqual(r.bad, [], label);
        assert.equal(await dlg.locator('.dlg-panel').evaluate((e) => e.scrollWidth <= e.clientWidth), true, label);
        assert.deepEqual(await p.page.evaluate(tooSmall, '.dlg'), [], label);
      };
      await check('sheet');
      await dlg.locator('#refuse-btn').click();
      await check('refusal confirmation');
      await dlg.locator('.msg-copy').scrollIntoViewIfNeeded();
      await p.page.screenshot({ path: join(SHOTS, `cv-space-${width}.png`), fullPage: true });
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

// ---- the sheet's follow-up texts and status proposals: shared fixtures ----
const patchApp = (docs, num, patch) => {
  for (const [k, v] of Object.entries(docs)) if (k.startsWith('snapshot/apps-')) for (const a of v.items) if (a.num === num) Object.assign(a, patch);
  return docs;
};
const BOREALIS_TEXT = 'Bonjour,\n\nJe me permets de revenir vers vous au sujet de ma candidature au poste de Data Lead.\n\nBien cordialement,\nCamille Test';

// final wave F8: a request button is disabled while its request is in flight (double click = one request), and
// enabled again when the request fails.
const slowRequests = (p) => p.page.evaluate(() => {
  window.__slow = { failNext: false };
  for (const name of ['requestWhy', 'requestRetouche', 'requestStatus', 'requestNote']) {
    const orig = CapData[name];
    CapData[name] = async (...args) => {
      await new Promise((r) => setTimeout(r, 250));
      if (window.__slow.failNext) { window.__slow.failNext = false; throw new Error('Réseau indisponible'); }
      return orig(...args);
    };
  }
});

test('Espace CV and sheet: a double click on why, retouche, refusal, status or note writes one request', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    await slowRequests(p);
    const dlg = await openSheet(p, 1);
    const count = async (type) => (await requests(p)).filter((r) => r.type === type).length;
    await dlg.locator('#detail-why').fill('Leur produit sert les équipes terrain.');
    await dlg.locator('#why-send').dblclick();
    await dlg.locator('#form-why .req-done').waitFor();
    await dlg.locator('#detail-retouche').fill('Mettre la roadmap en avant');
    await dlg.locator('#retouche-send').dblclick();
    await dlg.locator('#form-retouche .req-done').waitFor();
    await dlg.locator('#detail-note').fill('Relancer après le salon');
    await dlg.locator('#detail-note-send').dblclick();
    await p.page.waitForFunction(() => document.querySelector('#detail-note').value === '');
    await dlg.locator('#detail-status').selectOption('Applied');
    await dlg.locator('#detail-status-send').dblclick();
    await p.page.waitForFunction(() => !document.querySelector('#detail-status-send').disabled);
    await p.page.waitForTimeout(400);
    assert.deepEqual([await count('why'), await count('retouche'), await count('note'), await count('status')], [1, 1, 1, 1]);
    await dlg.locator('#refuse-btn').click();
    await dlg.locator('#refuse-confirm').dblclick();
    await dlg.locator('#refuse .req-done').waitFor();
    await p.page.waitForTimeout(400);
    assert.equal((await requests(p)).filter((r) => r.type === 'status' && r.to_status === 'Discarded').length, 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Sheet: a failed note request enables its button again; the retry writes one note', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    await slowRequests(p);
    const dlg = await openSheet(p, 1);
    await p.page.evaluate(() => { window.__slow.failNext = true; });
    await dlg.locator('#detail-note').fill('Relancer après le salon');
    await dlg.locator('#detail-note-send').click();
    assert.equal(await dlg.locator('#detail-note-send').isDisabled(), true, 'disabled while in flight');
    await dlg.locator('#err-note').waitFor();
    assert.match(await dlg.locator('#err-note').innerText(), /Réseau indisponible/);
    assert.equal(await dlg.locator('#detail-note-send').isDisabled(), false, 'enabled again after the failure');
    await dlg.locator('#detail-note-send').click();
    await p.page.waitForFunction(() => document.querySelector('#detail-note').value === '');
    assert.equal((await requests(p)).filter((r) => r.type === 'note').length, 1);
  } finally { await p.close(); }
});

// ---- « Valider pour envoi »: the candidate validates a ready dossier; « postule » then fills the form without questions ----
const VALIDATE_HELP = 'Sur le Mac, « postule » remplira ce formulaire sans question ; vous cliquerez vous-même sur « Envoyer ».';
const VALIDATED_AT = '2026-11-26T09:15:00Z';

test('Espace CV « Valider pour envoi »: only for a ready dossier of an Evaluated application, without a retouche asked for', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    const dlg = await openSheet(p, 1);
    const box = dlg.locator('#validate-box');
    assert.equal((await box.locator('#validate-btn').innerText()).trim(), 'Valider pour envoi');
    assert.ok(await box.locator('#validate-btn').evaluate((b) => b.classList.contains('btn-acc')), 'primary button');
    assert.equal((await box.locator('.validate-help').innerText()).trim(), VALIDATE_HELP);
    assert.equal(await box.locator('#unvalidate-btn, .validated-badge').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const hidden = [
    ['à vérifier', withDossier(1, { state: 'a_verifier', check_reasons: ['titre différent'] })],
    ['retouche demandée', withDossier(1, { state: 'a_refaire', retouche_pending: true })],
    ['retouche pending in the snapshot', withDossier(1, { retouche_pending: true })],
    ['retouche request pending', { ...withDossier(1), 'requests/r-ret': { type: 'retouche', ref: 1, text: 'Plus court', created_at: '2026-11-27T08:00:00Z', state: 'pending' } }],
    ['already sent', withDossier(1, {}, { status: 'Applied', applied_on: '2026-11-26' })],
    ['validated but no longer Evaluated', withDossier(1, { validated_at: VALIDATED_AT }, { status: 'Discarded' })],
    ['status request pending', { ...withDossier(1), 'requests/r-st': { type: 'status', ref: 1, from_status: 'Evaluated', to_status: 'Discarded', created_at: '2026-11-27T08:00:00Z', state: 'pending' } }],
  ];
  for (const [label, docs] of hidden) {
    const q = await openCv({ docs });
    try {
      const dlg = await openSheet(q, 1);
      await dlg.locator('.cv-space').waitFor();
      assert.equal(await dlg.locator('#validate-box, #validate-btn, #unvalidate-btn').count(), 0, label);
      assert.deepEqual(q.errors, [], label);
    } finally { await q.close(); }
  }
});

test('Espace CV: « Valider pour envoi » writes a valider request and shows « Validé pour envoi » at once; « Annuler la validation » undoes it', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('#validate-btn').click();
    await dlg.locator('#unvalidate-btn').waitFor();
    const reqs = await requests(p);
    assert.equal(reqs.length, 1);
    assert.deepEqual(Object.keys(reqs[0]).sort(), ['created_at', 'prepared_at', 'ref', 'state', 'type']);
    assert.deepEqual([reqs[0].type, reqs[0].ref, reqs[0].state], ['valider', 1, 'pending']);
    assert.equal(reqs[0].prepared_at, dossierOf(1).prepared_at, 'the version of the dossier shown on the page');
    const box = dlg.locator('#validate-box');
    assert.equal((await box.locator('.validated-badge').innerText()).trim(), 'Validé pour envoi');
    assert.equal((await box.locator('.validate-date').innerText()).trim(), 'le 27 nov.');
    assert.equal((await box.locator('#unvalidate-btn').innerText()).trim(), 'Annuler la validation');
    assert.ok(await box.locator('#unvalidate-btn').evaluate((b) => b.classList.contains('btn-soft')), 'secondary button');
    assert.equal(await box.locator('#validate-btn').count(), 0);
    assert.equal(await p.page.evaluate(() => document.activeElement?.id), 'unvalidate-btn');
    assert.equal((await dlg.locator('[data-block=head] .dossier-badge').innerText()).trim(), 'Validée');
    await p.page.waitForFunction(() => /validation pour envoi/.test(document.querySelector('#detail-pending')?.textContent || ''));
    // reopening the sheet keeps the validated state (the request is pending)
    await p.page.keyboard.press('Escape');
    let again = await openSheet(p, 1);
    await again.locator('#unvalidate-btn').waitFor();
    await again.locator('#unvalidate-btn').click();
    await again.locator('#validate-btn').waitFor();
    assert.equal(await p.page.evaluate(() => document.activeElement?.id), 'validate-btn');
    const types = (await requests(p)).sort((a, b) => a.created_at.localeCompare(b.created_at)).map((r) => r.type);
    assert.deepEqual(types, ['valider', 'devalider']);
    assert.equal((await again.locator('[data-block=head] .dossier-badge').innerText()).trim(), 'Prête');
    await p.page.keyboard.press('Escape');
    again = await openSheet(p, 1);
    await again.locator('#validate-btn').waitFor();
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Espace CV: a dossier validated in the snapshot shows the badge with its date; a pending devalider shows the button again', async () => {
  const p = await openCv({ docs: withDossier(1, { validated_at: VALIDATED_AT }) });
  try {
    const dlg = await openSheet(p, 1);
    const box = dlg.locator('#validate-box');
    assert.equal((await box.locator('.validated-badge').innerText()).trim(), 'Validé pour envoi');
    assert.equal((await box.locator('.validate-date').innerText()).trim(), 'le 26 nov.');
    assert.equal(await box.locator('#validate-btn').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const docs = { ...withDossier(1, { validated_at: VALIDATED_AT }), 'requests/r-un': { type: 'devalider', ref: 1, created_at: '2026-11-27T08:00:00Z', state: 'pending' } };
  const q = await openCv({ docs });
  try {
    const dlg = await openSheet(q, 1);
    await dlg.locator('#validate-btn').waitFor();
    assert.equal(await dlg.locator('.validated-badge').count(), 0);
  } finally { await q.close(); }
});

test('Espace CV: hostile validated_at is never shown; a failed request says why and enables the button again; a double click writes one request', async () => {
  const p = await openCv({ docs: withDossier(1, { validated_at: HOSTILE }, { company: HOSTILE }) });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('#validate-btn').waitFor();
    assert.equal(await dlg.locator('.validated-badge').count(), 0, 'a malformed date is not a validation');
    assert.equal(await p.page.locator('img[src=x]').count(), 0);
    // failure: the request cannot be written
    await p.page.evaluate(() => {
      window.__slow = { failNext: true };
      const orig = { v: CapData.requestValidate };
      CapData.requestValidate = async (...args) => {
        await new Promise((r) => setTimeout(r, 250));
        if (window.__slow.failNext) { window.__slow.failNext = false; throw new Error('Réseau indisponible'); }
        return orig.v(...args);
      };
    });
    await dlg.locator('#validate-btn').click();
    assert.equal(await dlg.locator('#validate-btn').isDisabled(), true, 'disabled while in flight');
    await dlg.locator('#err-validate').waitFor();
    assert.match(await dlg.locator('#err-validate').innerText(), /Réseau indisponible/);
    assert.equal(await dlg.locator('#validate-btn').isDisabled(), false);
    assert.deepEqual(await requests(p), []);
    await dlg.locator('#validate-btn').dblclick();
    await dlg.locator('#unvalidate-btn').waitFor();
    await p.page.waitForTimeout(400);
    assert.deepEqual((await requests(p)).map((r) => r.type), ['valider']);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Espace CV: a retouche asked in the sheet removes « Valider pour envoi »', async () => {
  const p = await openCv({ docs: withDossier(1, { validated_at: VALIDATED_AT }) });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('#unvalidate-btn').waitFor();
    await dlg.locator('#detail-retouche').fill('Mettre la roadmap en avant');
    await dlg.locator('#retouche-send').click();
    await dlg.locator('#form-retouche .req-done').waitFor();
    assert.equal(await dlg.locator('#validate-box').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

for (const width of [360, 430]) {
  test(`Espace CV « Valider pour envoi » at ${width}px: no horizontal overflow, controls at least 44px tall, before and after`, async () => {
    const p = await openCv({ docs: withDossier(1), device: { width, height: 900 }, reducedMotion: true });
    try {
      const dlg = await openSheet(p, 1);
      const check = async (label) => {
        const r = await p.page.evaluate(overflowScan);
        assert.ok(r.sw <= r.W, `${label}: scrollWidth ${r.sw} > ${r.W}`);
        assert.deepEqual(r.bad, [], label);
        assert.equal(await dlg.locator('.dlg-panel').evaluate((e) => e.scrollWidth <= e.clientWidth), true, label);
        assert.deepEqual(await p.page.evaluate(tooSmall, '.dlg'), [], label);
      };
      await dlg.locator('#validate-btn').scrollIntoViewIfNeeded();
      await check('to validate');
      await p.page.screenshot({ path: join(SHOTS, `validate-${width}.png`), fullPage: true });
      await dlg.locator('#validate-btn').click();
      await dlg.locator('#unvalidate-btn').waitFor();
      await check('validated');
      await p.page.screenshot({ path: join(SHOTS, `validated-${width}.png`), fullPage: true });
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

const LETTER_WAIT = 'La lettre est en cours d\'écriture : vous pourrez valider après l\'avoir relue.';

test('Espace CV: while the letter is being written (why given), « Valider pour envoi » waits for it', async () => {
  for (const [label, docs] of [
    ['why in the snapshot', withDossier(1, { has_why: true })],
    ['why in the snapshot, already validated', withDossier(1, { has_why: true, validated_at: VALIDATED_AT })],
    ['why request pending', { ...withDossier(1), 'requests/r-why': { type: 'why', ref: 1, text: 'Leur produit.', created_at: '2026-11-27T08:00:00Z', state: 'pending' } }],
  ]) {
    const p = await openCv({ docs });
    try {
      const dlg = await openSheet(p, 1);
      await dlg.locator('#validate-box').waitFor();
      assert.equal((await dlg.locator('#validate-box').innerText()).trim(), LETTER_WAIT, label);
      assert.equal(await dlg.locator('#validate-btn, #unvalidate-btn').count(), 0, label);
      assert.deepEqual(p.errors, [], label);
    } finally { await p.close(); }
  }
  // a letter already written: the button is back
  const q = await openCv({ docs: withDossier(1, { has_why: true, letter_state: 'prete' }) });
  try {
    const dlg = await openSheet(q, 1);
    await dlg.locator('#validate-btn').waitFor();
  } finally { await q.close(); }
  // the why answered in the sheet: the button gives way to the line at once
  const r = await openCv({ docs: withDossier(1) });
  try {
    const dlg = await openSheet(r, 1);
    await dlg.locator('#validate-btn').waitFor();
    await dlg.locator('#detail-why').fill('Leur produit sert les équipes terrain.');
    await dlg.locator('#why-send').click();
    await dlg.locator('#form-why .req-done').waitFor();
    assert.equal((await dlg.locator('#validate-box').innerText()).trim(), LETTER_WAIT);
    assert.equal(await dlg.locator('#validate-btn').count(), 0);
    assert.deepEqual(r.errors, []);
  } finally { await r.close(); }
});

// ---- Task 8: the sheet (fiche), one block per concern, opened from Offres ----
// a contact (fictitious recruiter) on the dossier of app `num`; works on an app with no dossier too (then dossier = {contact})
const CONTACT = { name: 'Léa Martin', title: 'Responsable recrutement', profile_url: 'https://www.linkedin.com/in/lea-martin-test/',
  search_url: 'https://www.linkedin.com/search/results/people/?keywords=Acme%20recrutement', source_url: 'https://www.acme.test/equipe',
  found_at: '2026-11-26T08:00:00Z', note: 'Bonjour Léa, je candidate au poste de Data Lead chez Acme.', message: 'Merci d\'avoir accepté.\n\nJe serais ravie d\'échanger sur le poste.', contacted_at: null };
const withContact = (num, patch = {}, docs = DOCS) => {
  const d = structuredClone(docs);
  for (const [k, v] of Object.entries(d)) if (k.startsWith('snapshot/apps-')) for (const a of v.items) if (a.num === num) a.dossier = { ...(a.dossier || {}), contact: patch === null ? null : { ...CONTACT, ...patch } };
  return d;
};
const blockOrder = (p) => p.page.locator('#app-detail [data-block]').evaluateAll((els) => els.map((e) => e.dataset.block));
const LETTER = 'Bonjour 😀 à tous.\n\nDeuxième paragraphe.\n\nCordialement';

test('Sheet: blocks in the order head, lieu, decision, documents, kit, contact, suivi; no decision and no documents without a dossier; no contact block without a contact', async () => {
  const p = await openCv({ docs: withContact(1, {}, withDossier(1)) });
  try {
    await openSheet(p, 1);
    assert.deepEqual(await blockOrder(p), ['head', 'lieu', 'decision', 'documents', 'kit', 'contact', 'suivi']); // fixture communes: 1 and 3
    assert.ok(await p.page.locator('#app-detail details.fiche-block').count() >= 7);
    await p.page.keyboard.press('Escape');
    await openSheet(p, 3);
    assert.deepEqual(await blockOrder(p), ['head', 'lieu', 'kit', 'suivi'], 'no contact: no contact block');
    assert.equal(await p.page.locator('#app-detail #validate-btn, #app-detail #form-retouche, #app-detail #refuse-btn, #app-detail .letter-text').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Sheet head: score, « Pourquoi cette note » (two strengths then two gaps, cleaned), salary, age, links', async () => {
  const p = await openCv({ docs: withApp(1, { salary: '55 à 60 k€ brut' }) });
  try {
    const dlg = await openSheet(p, 1);
    const head = dlg.locator('[data-block=head]');
    assert.match(await head.locator('.detail-chips').innerText(), /4[,.]2\/5/);
    const why = head.locator('.fiche-why');
    assert.equal((await why.locator('strong').innerText()).trim(), 'Pourquoi cette note');
    assert.deepEqual(await why.locator('.why-item').allInnerTexts(), [
      'five years leading product teams on B2B platforms', 'Strong overlap with the stated discovery practice',
      'no direct experience with the French public sector', 'no certification mentioned in the posting is held']);
    assert.equal(await why.locator('.why-item.good').count(), 2);
    assert.equal(await why.locator('.why-item.gap').count(), 2);
    assert.doesNotMatch(await why.innerText(), /[✅❌⚠]|Strength|Gap:/u);
    assert.equal((await head.locator('.fiche-salary').innerText()).trim(), '55 à 60 k€ brut');
    assert.match(await head.locator('.age-badge').innerText(), /annonce de 9 jours/);
    const offer = head.locator('.detail-links a', { hasText: "Voir l'offre" });
    assert.equal(await offer.getAttribute('href'), 'https://jobs.acme.fr/offres/product-manager-42');
    assert.equal(await offer.getAttribute('rel'), 'noopener noreferrer');
    const report = head.locator('button.report-open');
    assert.equal((await report.innerText()).trim(), 'Rapport');
    assert.equal(await head.locator('.report-box').evaluate((e) => e.open), false);
    await report.click();
    assert.equal(await head.locator('.report-box').evaluate((e) => e.open), true);
    assert.match(await head.locator('.report-box').innerText(), /Product \/ Platform/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no salary, no report, hostile url: none of them is shown, and nothing is a link to javascript:
  const q = await openCv({ docs: withApp(1, { url: 'javascript:alert(1)', report_num: null }) });
  try {
    const dlg = await openSheet(q, 1);
    assert.equal(await dlg.locator('.fiche-salary, .fiche-why, button.report-open').count(), 0);
    assert.equal(await dlg.locator('a[href^="javascript"], a:has-text("Voir l\'offre")').count(), 0);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('Sheet documents: the letter\'s text in paragraphs with its counts and a « Copier » that copies plain text', async () => {
  const p = await openCv({ docs: withDossier(1, { letter_text: LETTER }), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    const box = dlg.locator('[data-block=documents] .letter-box');
    assert.equal((await box.locator('h4').innerText()).trim(), 'Texte de la lettre');
    assert.deepEqual(await box.locator('.letter-text p').allInnerTexts(), ['Bonjour 😀 à tous.', 'Deuxième paragraphe.', 'Cordialement']);
    assert.equal((await box.locator('.letter-count').innerText()).trim(), '7 mots · 53 caractères', 'words split on whitespace, characters are code points');
    const btn = box.locator('.letter-copy');
    assert.equal((await btn.innerText()).trim(), 'Copier');
    await btn.click();
    await toastText(p, /copiée/);
    assert.deepEqual(await p.page.evaluate(() => window.__copied), [LETTER], 'plain text, paragraphs separated by a blank line');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a refused copy selects the text and says so
  const q = await openCv({ docs: withDossier(1, { letter_text: LETTER }), init: clipboardStub });
  try {
    const dlg = await openSheet(q, 1);
    await q.page.evaluate(() => { window.__clipFail = true; });
    await dlg.locator('.letter-copy').click();
    assert.match(await dlg.locator('#err-letter-copy').innerText(), /Copie impossible/);
    assert.equal(await q.page.evaluate(() => getSelection().toString().includes('Deuxième paragraphe.')), true);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
  // no letter_text: no block; hostile text stays text
  const r = await openCv({ docs: withDossier(1, { letter_text: null }) });
  try {
    assert.equal(await (await openSheet(r, 1)).locator('.letter-box').count(), 0);
  } finally { await r.close(); }
  const h = await openCv({ docs: withDossier(1, { letter_text: `${HOSTILE}\n\n${HOSTILE}` }) });
  try {
    const dlg = await openSheet(h, 1);
    assert.equal(await dlg.locator('.letter-text img').count(), 0);
    assert.equal((await dlg.locator('.letter-text p').first().innerText()).trim(), HOSTILE);
    assert.deepEqual(h.dialogs, []);
  } finally { await h.close(); }
});

test('Sheet: the « Validée » badge only while the offer is Evaluated; focus goes back to the Offres row button on close', async () => {
  const p = await openCv({ docs: withDossier(1, { validated_at: VALIDATED_AT }) });
  try {
    await go(p, 'offres');
    const row = p.page.locator('.offer[data-num="1"] .row-open');
    assert.match(await p.page.locator('.offer[data-num="1"] .dossier-badge').innerText(), /Validée/);
    await row.focus();
    await row.click();
    const dlg = p.page.locator('#app-detail');
    await dlg.waitFor();
    assert.equal((await dlg.locator('[data-block=head] .dossier-badge').innerText()).trim(), 'Validée');
    await p.page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });
    assert.equal(await p.page.evaluate(() => document.activeElement?.classList.contains('row-open') && document.activeElement.closest('.offer')?.dataset.num), '1');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await openCv({ docs: withDossier(1, { validated_at: VALIDATED_AT }, { status: 'Applied' }) });
  try {
    const dlg = await openSheet(q, 1);
    assert.equal((await dlg.locator('[data-block=head] .dossier-badge').innerText()).trim(), 'Prête');
    assert.equal(await dlg.locator('#validate-box').count(), 0);
  } finally { await q.close(); }
});

test('Sheet: CapFiche.refresh shows the pending requests of the row without rebuilding the sheet', async () => {
  const p = await openCv({ docs: withDossier(1) });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('#detail-note').fill('à garder');
    await p.page.evaluate(() => CapFiche.refresh({ ...CapData.state, pending: [{ id: 'x', ref: 1, type: 'note', state: 'pending' }] }));
    assert.match(await dlg.locator('#detail-pending').innerText(), /En attente de synchronisation/);
    assert.equal(await dlg.locator('#detail-note').inputValue(), 'à garder');
  } finally { await p.close(); }
});

// ---- Kit: the fixed fields and the offer's answers, each copied by hand into the application form ----
const kitOf = (docs) => docs['snapshot/meta'].kit;
const withAnswers = (num, answers, dossierPatch = {}, appPatch = {}) => withDossier(num, { answers, ...dossierPatch }, appPatch);
const withKit = (docs, kit) => { const d = structuredClone(docs); d['snapshot/meta'].kit = kit; return d; };
const copied = (p) => p.page.evaluate(() => window.__copied);
const SHORT187 = 'a'.repeat(187);

test('Kit: fixed fields, one row per kit entry in order, « Copier » puts the exact value in the clipboard; an empty kit has no fixed part', async () => {
  const p = await openCv({ docs: DOCS, init: clipboardStub });
  try {
    const dlg = await openSheet(p, 3);
    const kit = dlg.locator('[data-block=kit]');
    assert.equal(await kit.isVisible(), true);
    const rows = kit.locator('.kit-fixed .kit-row');
    const expected = kitOf(DOCS);
    assert.equal(await rows.count(), expected.length);
    assert.deepEqual(await rows.locator('.kit-label').allInnerTexts(), expected.map((k) => k.label));
    assert.deepEqual(await rows.locator('.kit-value').allInnerTexts(), expected.map((k) => k.value));
    assert.deepEqual(await rows.locator('.kit-copy').allInnerTexts(), expected.map(() => 'Copier'));
    const i = expected.findIndex((k) => k.key === 'phone_intl');
    await rows.nth(i).locator('.kit-copy').click();
    assert.deepEqual(await copied(p), ['+33 6 12 34 56 78']);
    assert.match(await kit.innerText(), /Ne cliquez pas sur Envoyer avant d'avoir relu/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no kit and nothing specific to the offer: no fixed part (and no block at all for an offer without a dossier)
  const q = await openCv({ docs: withKit(DOCS, []) });
  try {
    const dlg = await openSheet(q, 3);
    assert.equal(await dlg.locator('[data-block=kit] .kit-fixed').count(), 0);
    assert.equal(await dlg.locator('[data-block=kit]').isVisible(), false);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
  // no kit but a dossier with answers: the offer part still shows, the fixed part does not
  const r = await openCv({ docs: withKit(withAnswers(1, [{ q: 'Disponibilité ?', a: 'Sous un mois.', a_short: null, origin: null }]), []) });
  try {
    const dlg = await openSheet(r, 1);
    assert.equal(await dlg.locator('[data-block=kit] .kit-fixed').count(), 0);
    assert.equal(await dlg.locator('[data-block=kit] .kit-offer .kit-answer').count(), 1);
  } finally { await r.close(); }
});

test('Kit: offer part. short and standard versions with counters, annonce questions first, source, message, salary', async () => {
  const answers = [
    { q: 'Disponibilité ?', a: 'Sous un mois.', a_short: SHORT187, origin: null },
    { q: 'Votre motivation ?', a: 'b'.repeat(520), a_short: 'c'.repeat(260), origin: null },
    { q: 'Prétentions ?', a: 'Autour de 42 k€.', a_short: null, origin: 'annonce' },
  ];
  const p = await openCv({ docs: withAnswers(1, answers, { message: 'Bonjour,\n\nVoici ma candidature.', source_choice: 'LinkedIn' }), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    const offer = dlg.locator('[data-block=kit] .kit-offer');
    assert.equal((await offer.locator('.kit-ann h4').innerText()).trim(), "Questions de l'annonce");
    const qs = await offer.locator('.kit-answer .kit-q').allInnerTexts();
    assert.deepEqual(qs.map((s) => s.trim()), ['Prétentions ?', 'Disponibilité ?', 'Votre motivation ?'], 'annonce questions first');
    assert.equal(await offer.locator('.kit-ann .kit-answer').count(), 1);
    const first = offer.locator('.kit-answer').first();
    assert.equal(await first.locator('.kit-version').count(), 1, 'no a_short: the standard version only');
    assert.equal((await first.locator('.kit-version .kit-vlabel').innerText()).trim(), 'Standard');
    const disp = offer.locator('.kit-answer', { hasText: 'Disponibilité' });
    assert.deepEqual(await disp.locator('.kit-vlabel').allInnerTexts(), ['Courte', 'Standard']);
    assert.equal((await disp.locator('.kit-version[data-version=short] .kit-count').innerText()).trim(), '187 / 250');
    assert.equal(await disp.locator('.kit-count.over').count(), 0);
    const mot = offer.locator('.kit-answer', { hasText: 'motivation' });
    assert.equal((await mot.locator('[data-version=short] .kit-count').innerText()).trim(), '260 / 250');
    assert.equal((await mot.locator('[data-version=standard] .kit-count').innerText()).trim(), '520 / 500');
    assert.equal(await mot.locator('.kit-count.over').count(), 2, 'soft limits: orange, nothing refused');
    await disp.locator('[data-version=short] .kit-copy').click();
    assert.deepEqual(await copied(p), [SHORT187]);
    assert.equal((await offer.locator('.kit-source .kit-q').innerText()).trim(), 'Comment avez-vous connu ce poste ?');
    assert.equal((await offer.locator('.kit-source .kit-text').innerText()).trim(), 'LinkedIn');
    assert.equal((await offer.locator('.kit-message h4, .kit-message .kit-q').first().innerText()).trim(), 'Message au recruteur');
    assert.match(await offer.locator('.kit-message .kit-text').innerText(), /Voici ma candidature/);
    await offer.locator('.kit-message .kit-copy').click();
    assert.equal((await copied(p)).at(-1), 'Bonjour,\n\nVoici ma candidature.');
    const sal = offer.locator('.kit-salary');
    assert.equal((await sal.locator('h4, .kit-q').first().innerText()).trim(), 'Prétention salariale');
    const salary = kitOf(DOCS).filter((k) => k.key.startsWith('salary_')).map((k) => k.value);
    assert.deepEqual((await sal.locator('.kit-text').allInnerTexts()).map((s) => s.trim()), salary);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no source_choice: no « Comment avez-vous connu ce poste ? »
  const q = await openCv({ docs: withAnswers(1, answers, { source_choice: null }) });
  try {
    const dlg = await openSheet(q, 1);
    assert.equal(await dlg.locator('.kit-source').count(), 0);
  } finally { await q.close(); }
});

test('Kit: the copied text is plain (no ** and no leading list marker); a refused clipboard asks to select the text and selects it', async () => {
  const md = '**Très** motivé.\n\n- première puce\n- seconde puce\n\n\n\n## Titre\nFin __ici__.';
  const answers = [{ q: 'Motivation ?', a: md, a_short: null, origin: null }];
  const p = await openCv({ docs: withAnswers(1, answers), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    await dlg.locator('.kit-answer .kit-copy').click();
    assert.deepEqual(await copied(p), ['Très motivé.\n\npremière puce\nseconde puce\n\nTitre\nFin ici.']);
    await p.page.evaluate(() => { window.__clipFail = true; });
    await dlg.locator('.kit-answer .kit-copy').click();
    assert.match(await dlg.locator('#err-kit-copy').innerText(), /électionnez le texte/i);
    assert.equal(await p.page.evaluate(() => getSelection().toString().includes('seconde puce')), true);
    const sel = await p.page.evaluate(() => getSelection().toString());
    assert.doesNotMatch(sel, /\*\*|__|^\s*[-*+] |^#/m, 'the selected text is plain too');
    assert.match(await dlg.locator('.kit-answer .kit-text').innerText(), /^Très motivé\./);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const k = await openCv({ docs: DOCS, init: clipboardStub });
  try {
    const dlg = await openSheet(k, 3);
    await k.page.evaluate(() => { window.__clipFail = true; });
    await dlg.locator('.kit-fixed .kit-row').nth(2).locator('.kit-copy').click();
    assert.match(await dlg.locator('#err-kit-copy').innerText(), /électionnez le texte/i);
    assert.equal(await k.page.evaluate(() => getSelection().toString().includes('camille@example.com')), true);
    assert.deepEqual(k.errors, []);
  } finally { await k.close(); }
  assert.equal(await (async () => { const b = await openCv({}); try { return await b.page.evaluate(() => CapUI.plainText('# T\n* a\n+ b\n\n\n\nc **d** __e__')); } finally { await b.close(); } })(), 'T\na\nb\n\nc d e');
});

test('Kit: ATS alert for Workday and SmartRecruiters; the « Envoyer » reminder always', async () => {
  const ALERT = 'Workday / SmartRecruiters remplissent votre parcours depuis le CV : relisez chaque champ';
  for (const ats of ['workday', 'smartrecruiters']) {
    const p = await openCv({ docs: withApp(3, { ats }) });
    try {
      const dlg = await openSheet(p, 3);
      assert.equal((await dlg.locator('[data-block=kit] .kit-alert-ats').innerText()).trim(), ALERT);
      assert.match(await dlg.locator('[data-block=kit] .kit-alert-send').innerText(), /Ne cliquez pas sur Envoyer avant d'avoir relu/);
    } finally { await p.close(); }
  }
  const q = await openCv({ docs: withApp(3, { ats: 'greenhouse' }) });
  try {
    const dlg = await openSheet(q, 3);
    assert.equal(await dlg.locator('.kit-alert-ats').count(), 0);
    assert.equal(await dlg.locator('.kit-alert-send').count(), 1);
  } finally { await q.close(); }
});

test('Kit: hostile values in an answer, the source, the message or the kit are shown as text', async () => {
  const kit = [{ key: 'city', label: HOSTILE, value: HOSTILE }, { key: 'email', label: 'E-mail', value: HOSTILE }];
  const answers = [{ q: HOSTILE, a: HOSTILE, a_short: HOSTILE, origin: 'annonce' }];
  const p = await openCv({ docs: withKit(withAnswers(1, answers, { source_choice: HOSTILE, message: HOSTILE }), kit), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    const k = dlg.locator('[data-block=kit]');
    assert.equal(await k.locator('img').count(), 0);
    assert.equal((await k.locator('.kit-fixed .kit-value').first().innerText()).trim(), HOSTILE);
    assert.equal((await k.locator('.kit-answer .kit-q').innerText()).trim(), HOSTILE);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

for (const width of [360, 430]) {
  test(`Kit at ${width}px: no horizontal overflow, every control at least 44px tall`, async () => {
    const long = 'x'.repeat(120);
    const answers = [{ q: `Question ${long}`, a: `${long} ${long}`, a_short: long, origin: 'annonce' }, { q: 'Disponibilité ?', a: 'Sous un mois.', a_short: null, origin: null }];
    const kit = [...kitOf(DOCS), { key: 'linkedin', label: 'LinkedIn', value: `https://www.linkedin.com/in/${long}` }];
    const p = await openCv({ docs: withKit(withAnswers(1, answers, { source_choice: 'LinkedIn' }, { ats: 'workday' }), kit), device: { width, height: 900 }, reducedMotion: true, init: clipboardStub });
    try {
      const dlg = await openSheet(p, 1);
      await dlg.locator('[data-block=kit] .kit-copy').first().waitFor();
      const r = await p.page.evaluate(() => {
        const panel = document.querySelector('#app-detail .dlg-panel');
        const bad = [...document.querySelectorAll('#app-detail [data-block=kit] button, #app-detail [data-block=kit] summary')].filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.className || e.tagName);
        return { over: panel.scrollWidth - panel.clientWidth, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, bad };
      });
      assert.ok(r.over <= 0 && r.doc <= 0, `overflow ${JSON.stringify(r)}`);
      assert.deepEqual(r.bad, []);
    } finally { await p.close(); }
  });
}

test('Kit: a fixed value starting with + or # is copied unchanged; the letter counter counts the copied plain text', async () => {
  const kit = [{ key: 'phone_intl', label: 'Téléphone', value: '+ 33 6 12 34 56 78' }, { key: 'city', label: 'Adresse', value: '# 12 rue X' }];
  const p = await openCv({ docs: withKit(DOCS, kit), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 3);
    await dlg.locator('.kit-fixed .kit-row').nth(0).locator('.kit-copy').click();
    await dlg.locator('.kit-fixed .kit-row').nth(1).locator('.kit-copy').click();
    assert.deepEqual(await copied(p), ['+ 33 6 12 34 56 78', '# 12 rue X']);
  } finally { await p.close(); }
  const q = await openCv({ docs: withDossier(1, { letter_text: 'Un **gras** mot.\n\n- puce' }), init: clipboardStub });
  try {
    const dlg = await openSheet(q, 1);
    assert.equal((await dlg.locator('.letter-count').innerText()).trim(), '4 mots · 18 caractères', 'counted on « Un gras mot.\n\npuce »');
    assert.equal((await dlg.locator('.letter-text').innerText()).includes('**'), false);
    await dlg.locator('.letter-copy').click();
    assert.deepEqual(await copied(q), ['Un gras mot.\n\npuce']);
  } finally { await q.close(); }
});

// ---- Task 10: Recruteur and Suivi ----
const contactBlock = (dlg) => dlg.locator('[data-block=contact]');

test('Recruiter block: name, role, source host, date; « Ouvrir le profil » is a new-tab LinkedIn link; counters 200 and 500; each text has its « Copier »', async () => {
  const p = await openCv({ docs: withContact(1, {}, withDossier(1)), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    const c = contactBlock(dlg);
    const txt = await c.innerText();
    assert.match(txt, /Léa Martin/);
    assert.match(txt, /Responsable recrutement/);
    assert.match(txt, /acme\.test/);
    assert.match(txt, /26 nov/);
    const a = c.locator('a.contact-profile');
    assert.equal((await a.innerText()).trim(), 'Ouvrir le profil');
    assert.equal(await a.getAttribute('href'), 'https://www.linkedin.com/in/lea-martin-test/');
    assert.equal(await a.getAttribute('target'), '_blank');
    assert.equal(await a.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await c.locator('a.contact-search').count(), 0);
    const n1 = [...CONTACT.note].length, n2 = [...CONTACT.message].length;
    assert.equal((await c.locator('[data-text=note] .kit-count').innerText()).trim(), `${n1} / 200`);
    assert.equal((await c.locator('[data-text=message] .kit-count').innerText()).trim(), `${n2} / 500`);
    assert.equal(await c.locator('.kit-count.over').count(), 0);
    await c.locator('[data-text=note] .kit-copy').click();
    await c.locator('[data-text=message] .kit-copy').click();
    assert.deepEqual(await copied(p), [CONTACT.note, CONTACT.message]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Recruiter block: without a profile the button is « Chercher sur LinkedIn » to search_url; a long note turns its counter orange; a refused copy selects the text', async () => {
  const long = 'x'.repeat(250);
  const p = await openCv({ docs: withContact(1, { profile_url: null, note: long, message: 'y'.repeat(501) }, withDossier(1)), init: clipboardStub });
  try {
    const dlg = await openSheet(p, 1);
    const c = contactBlock(dlg);
    assert.equal(await c.locator('a.contact-profile').count(), 0);
    const s = c.locator('a.contact-search');
    assert.equal((await s.innerText()).trim(), 'Chercher sur LinkedIn');
    assert.equal(await s.getAttribute('href'), CONTACT.search_url);
    assert.equal(await s.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await c.locator('[data-text=note] .kit-count').evaluate((e) => e.classList.contains('over')), true);
    assert.equal(await c.locator('[data-text=message] .kit-count').evaluate((e) => e.classList.contains('over')), true);
    assert.equal((await c.locator('[data-text=note] .kit-count').innerText()).trim(), '250 / 200');
    assert.equal((await c.locator('[data-text=message] .kit-count').innerText()).trim(), '501 / 500');
    await p.page.evaluate(() => { window.__clipFail = true; });
    await c.locator('[data-text=note] .kit-copy').click();
    assert.match(await c.locator('.contact-err').innerText(), /électionnez le texte/i);
    assert.equal(await p.page.evaluate(() => getSelection().toString()), long);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Recruiter block: no contact, no block; no profile and no search link, no button at all', async () => {
  const p = await openCv({ docs: withContact(1, null, withDossier(1)) });
  try {
    const dlg = await openSheet(p, 1);
    assert.equal(await dlg.locator('[data-block=contact]').count(), 0);
  } finally { await p.close(); }
  const q = await openCv({ docs: withContact(3, { profile_url: null, search_url: 'https://evil.test/search/results/people/?keywords=x' }) });
  try {
    const dlg = await openSheet(q, 3);
    assert.equal(await contactBlock(dlg).count(), 1);
    assert.equal(await contactBlock(dlg).locator('a.contact-profile, a.contact-search').count(), 0);
    assert.equal(await contactBlock(dlg).locator('a[href*="evil"]').count(), 0);
  } finally { await q.close(); }
});

test('Recruiter block: hostile contact (look-alike host, javascript:, markup in the name) never renders as a link or as markup', async () => {
  const bad = ['https://linkedin.com.evil.test/in/x', 'https://evil.test/in/x?u=https://www.linkedin.com/in/x', 'javascript:alert(1)', 'http://www.linkedin.com/in/x',
    'https://user:pw@www.linkedin.com/in/x', 'https://www.linkedin.com:8443/in/x', ' https://www.linkedin.com/in/x', 'https://www.linkedin.com/company/x', 'https://www.linkedin.com/in/x/y', 'https://m.linkedin.com/in/x'];
  for (const url of bad) {
    const p = await openCv({ docs: withContact(1, { profile_url: url, search_url: url, source_url: 'javascript:alert(1)', name: HOSTILE, title: HOSTILE }, withDossier(1)) });
    try {
      const dlg = await openSheet(p, 1);
      const c = contactBlock(dlg);
      assert.equal(await c.locator('a').count(), 0, `a link for ${url}`);
      assert.equal(await c.locator('img').count(), 0);
      assert.ok((await c.innerText()).includes(HOSTILE));
      assert.deepEqual(p.dialogs, []);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
  const q = await openCv({ docs: withContact(1, { source_url: 'javascript:alert(1)' }, withDossier(1)) });
  try {
    const dlg = await openSheet(q, 1);
    const c = contactBlock(dlg);
    assert.equal(await c.locator('a[href^="javascript"]').count(), 0);
    assert.equal(await c.locator('a').count(), 1, 'only the LinkedIn profile link');
    assert.deepEqual(await q.page.evaluate(() => [CapUI.isLinkedInProfileUrl('https://fr.linkedin.com/in/x'), CapUI.isLinkedInProfileUrl('https://linkedin.com/in/x/'), CapUI.isLinkedInProfileUrl('https://www.linkedin.com/in/'),
      CapUI.isLinkedInProfileUrl(null), CapUI.isLinkedInProfileUrl('https://www.linkedin.com/in/x\n')]), [true, true, false, false, false]);
  } finally { await q.close(); }
});

test('« J\'ai contacté »: one contacte request on a double click, then « Contacté le … »; hidden when contacted_at is set; kept after reopening before the sync', async () => {
  const p = await openCv({ docs: withContact(1, {}, withDossier(1)) });
  try {
    await p.page.evaluate(() => { const o = CapData.requestContacted; CapData.requestContacted = async (...a) => { await new Promise((r) => setTimeout(r, 250)); return o(...a); }; });
    const dlg = await openSheet(p, 1);
    await dlg.locator('#contacted-btn').dblclick();
    await dlg.locator('.contact-done').waitFor();
    assert.match(await dlg.locator('.contact-done').innerText(), /Contacté le \d+ nov/);
    await p.page.waitForTimeout(400);
    assert.equal((await requests(p)).filter((r) => r.type === 'contacte' && r.ref === 1).length, 1);
    assert.equal(await dlg.locator('#contacted-btn').count(), 0);
    await p.page.keyboard.press('Escape');
    const again = await openSheet(p, 1);
    assert.match(await again.locator('.contact-done').innerText(), /Contacté le/);
    assert.equal(await again.locator('#contacted-btn').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await openCv({ docs: withContact(1, { contacted_at: '2026-11-26T09:00:00Z' }, withDossier(1)) });
  try {
    const dlg = await openSheet(q, 1);
    assert.equal(await dlg.locator('#contacted-btn').count(), 0);
    assert.match(await dlg.locator('.contact-done').innerText(), /Contacté le 26 nov/);
  } finally { await q.close(); }
});

test('« J\'ai contacté »: a failed request enables the button again and says why', async () => {
  const p = await openCv({ docs: withContact(1, {}, withDossier(1)) });
  try {
    await p.page.evaluate(() => { CapData.requestContacted = async () => { throw new Error('Pas de contact enregistré pour cette offre'); }; });
    const dlg = await openSheet(p, 1);
    await dlg.locator('#contacted-btn').click();
    await dlg.locator('#err-contacted').waitFor();
    assert.match(await dlg.locator('#err-contacted').innerText(), /Pas de contact enregistré/);
    assert.equal(await dlg.locator('#contacted-btn').isDisabled(), false);
    assert.equal(await dlg.locator('.contact-done').count(), 0);
  } finally { await p.close(); }
});

const suivi = (dlg) => dlg.locator('[data-block=suivi]');

test('Suivi: status, history and next follow-up; the status and note forms sit under « Autre changement », closed', async () => {
  const p = await openCv({});
  try {
    const dlg = await openSheetRaw(p, 2);
    const s = suivi(dlg);
    const t = await s.innerText();
    assert.match(t, /Envoyée/);
    assert.match(t, /Prochaine relance/);
    assert.match(t, /17 nov/);
    assert.equal(await s.locator('.history li').count() > 0, true);
    const other = s.locator('details.suivi-other');
    assert.match(await other.locator('summary').innerText(), /Autre changement/);
    assert.equal(await other.evaluate((e) => e.open), false);
    assert.equal(await other.locator('#form-status').count(), 1);
    assert.equal(await other.locator('#form-note').count(), 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi: the block is open only when it carries an action to take now', async () => {
  const p = await openCv({});
  try {
    const isOpen = async (num) => { const dlg = await openSheetRaw(p, num); const o = await suivi(dlg).evaluate((e) => e.open); await p.page.keyboard.press('Escape'); return o; };
    assert.equal(await isOpen(2), true, 'Applied: « J\'ai relancé » and a due follow-up');
    assert.equal(await isOpen(7), false, 'Rejected: nothing to do');
  } finally { await p.close(); }
});

test('Suivi: « J\'ai envoyé » only for an Evaluated row; one status request → Applied on a double click; « Envoi enregistré »', async () => {
  const p = await openCv({ docs: withApp(3, { status: 'Evaluated' }) });
  try {
    await p.page.evaluate(() => { const o = CapData.requestStatus; CapData.requestStatus = async (...a) => { await new Promise((r) => setTimeout(r, 250)); return o(...a); }; });
    const dlg = await openSheetRaw(p, 3);
    assert.equal(await suivi(dlg).evaluate((e) => e.open), true);
    assert.equal(await dlg.locator('#sent-btn').count(), 1);
    assert.equal(await dlg.locator('#relance-btn').count(), 0);
    await dlg.locator('#sent-btn').dblclick();
    await dlg.locator('.sent-done').waitFor();
    assert.match(await dlg.locator('.sent-done').innerText(), /Envoi enregistré/);
    await p.page.waitForTimeout(400);
    const st = (await requests(p)).filter((r) => r.type === 'status');
    assert.equal(st.length, 1);
    assert.deepEqual([st[0].ref, st[0].from_status, st[0].to_status], [3, 'Evaluated', 'Applied']);
    assert.equal(await dlg.locator('#sent-btn').count(), 0);
    await p.page.keyboard.press('Escape');
    const again = await openSheet(p, 3);
    assert.equal(await again.locator('#sent-btn').count(), 0, 'a pending status request hides it');
    assert.match(await again.locator('.sent-done').textContent(), /Envoi enregistré/);
    assert.equal(await suivi(again).evaluate((e) => e.open), true, 'the confirmation keeps the block open');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await openCv({});
  try {
    for (const num of [2, 7]) { const dlg = await openSheet(q, num); assert.equal(await dlg.locator('#sent-btn').count(), 0, `row ${num}`); await q.page.keyboard.press('Escape'); }
  } finally { await q.close(); }
});

test('Suivi: the follow-up text of followups_due is shown with « Copier » (plain text); « J\'ai relancé » only for a sent row, one relance request', async () => {
  const p = await openCv({ init: clipboardStub });
  try {
    await p.page.evaluate(() => { const o = CapData.requestRelance; CapData.requestRelance = async (...a) => { await new Promise((r) => setTimeout(r, 250)); return o(...a); }; });
    const dlg = await openSheet(p, 2);
    const box = suivi(dlg).locator('.followup-box');
    assert.equal(await box.locator('.followup-text').evaluate((e) => e.textContent), BOREALIS_TEXT);
    await box.locator('.followup-copy').click();
    assert.deepEqual(await copied(p), [BOREALIS_TEXT]);
    await p.page.evaluate(() => { window.__clipFail = true; });
    await box.locator('.followup-copy').click();
    assert.match(await box.locator('.req-err').innerText(), /électionnez le texte/i);
    assert.equal(await p.page.evaluate(() => getSelection().toString()), BOREALIS_TEXT);
    await dlg.locator('#relance-btn').dblclick();
    await dlg.locator('.relance-done').waitFor();
    await p.page.waitForTimeout(400);
    assert.equal((await requests(p)).filter((r) => r.type === 'relance' && r.ref === 2).length, 1);
    assert.equal(await dlg.locator('#relance-btn').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await openCv({ docs: withApp(3, { status: 'Evaluated' }) });
  try {
    const dlg = await openSheet(q, 3);
    assert.equal(await dlg.locator('#relance-btn').count(), 0, 'Evaluated is not sent');
    await q.page.keyboard.press('Escape');
    const d7 = await openSheet(q, 7);
    assert.equal(await d7.locator('#relance-btn').count(), 0, 'Rejected is not followed up');
    await q.page.keyboard.press('Escape');
    const d5 = await openSheet(q, 5);
    assert.equal(await d5.locator('#relance-btn').count(), 1, 'Responded');
    assert.equal(await d5.locator('.followup-box').count(), 0, 'no text for this follow-up');
  } finally { await q.close(); }
});

test('Suivi: « Préparer le dossier » only for an Evaluated row with no dossier and no request; one preparer request; then « Demandé… »', async () => {
  const MSG = /Demandé, il sera prêt à la prochaine routine \(3 par jour au plus\)/;
  const p = await openCv({ docs: withApp(3, { status: 'Evaluated' }) });
  try {
    await p.page.evaluate(() => { const o = CapData.requestPrepare; CapData.requestPrepare = async (...a) => { await new Promise((r) => setTimeout(r, 250)); return o(...a); }; });
    const dlg = await openSheet(p, 3);
    await dlg.locator('#prepare-btn').dblclick();
    await dlg.locator('.prepare-done').waitFor();
    assert.match(await dlg.locator('.prepare-done').innerText(), MSG);
    await p.page.waitForTimeout(400);
    assert.equal((await requests(p)).filter((r) => r.type === 'preparer').length, 1);
    assert.equal(await dlg.locator('#prepare-btn').count(), 0);
    await p.page.keyboard.press('Escape');
    const again = await openSheet(p, 3);
    assert.match(await again.locator('.prepare-done').textContent(), MSG, 'a reopened sheet still shows the request');
    assert.equal(await again.locator('#prepare-btn').count(), 0);
  } finally { await p.close(); }
  for (const [num, patch, why] of [[1, {}, 'has a dossier'], [3, { status: 'Evaluated', prep_requested_at: '2026-11-26T08:00:00Z' }, 'already requested'], [2, {}, 'Applied']]) {
    const q = await openCv({ docs: withApp(num, patch) });
    try {
      const dlg = await openSheet(q, num);
      assert.equal(await dlg.locator('#prepare-btn').count(), 0, why);
      if (why === 'already requested') assert.match(await dlg.locator('.prepare-done').innerText(), MSG);
    } finally { await q.close(); }
  }
});

test('Suivi: a request refused by the page enables the button again and says why (sent, relance, prepare)', async () => {
  const p = await openCv({ docs: withApp(3, { status: 'Evaluated' }) });
  try {
    await p.page.evaluate(() => {
      for (const n of ['requestStatus', 'requestPrepare', 'requestRelance']) CapData[n] = async () => { throw new Error('Refusé : raison de test'); };
    });
    const dlg = await openSheet(p, 3);
    for (const [btn, err] of [['#sent-btn', '#err-sent'], ['#prepare-btn', '#err-prepare']]) {
      await dlg.locator(btn).click();
      await dlg.locator(err).waitFor();
      assert.match(await dlg.locator(err).innerText(), /raison de test/);
      assert.equal(await dlg.locator(btn).isDisabled(), false);
    }
    await p.page.keyboard.press('Escape');
    const r = await openSheet(p, 2);
    await r.locator('#relance-btn').click();
    await r.locator('#err-relance').waitFor();
    assert.match(await r.locator('#err-relance').innerText(), /raison de test/);
    assert.equal(await r.locator('#relance-btn').isDisabled(), false);
  } finally { await p.close(); }
});

for (const width of [360, 430]) {
  test(`Recruiter and Suivi at ${width}px: no horizontal overflow, every control at least 44px tall`, async () => {
    const long = 'x'.repeat(150);
    const p = await openCv({ docs: withContact(2, { name: long, title: long, note: long, message: long, source_url: `https://www.acme.test/${long}` }), device: { width, height: 900 }, reducedMotion: true, init: clipboardStub });
    try {
      const dlg = await openSheet(p, 2);
      await dlg.locator('[data-block=contact] .kit-copy').first().waitFor();
      await dlg.locator('details.suivi-other summary').click();
      const r = await p.page.evaluate(() => {
        const panel = document.querySelector('#app-detail .dlg-panel');
        const bad = [...document.querySelectorAll('#app-detail :is([data-block=contact], [data-block=suivi]) :is(button, a[href], summary)')].filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.className || e.tagName);
        return { over: panel.scrollWidth - panel.clientWidth, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, bad };
      });
      assert.ok(r.over <= 0 && r.doc <= 0, `overflow ${JSON.stringify(r)}`);
      assert.deepEqual(r.bad, []);
    } finally { await p.close(); }
  });
}

// ---- final review fixes ----
test('Sheet head: « Lieu » shows the exported location, escaped; nothing without one', async () => {
  const p = await openCv({ docs: withApp(1, { location: 'Lyon <b>x</b> & Co' }) });
  try {
    const dlg = await openSheetRaw(p, 1);
    const head = dlg.locator('[data-block=head]');
    assert.match(await head.locator('dt', { hasText: 'Lieu' }).innerText(), /^Lieu$/);
    assert.equal((await head.locator('.fiche-location').innerText()).trim(), 'Lyon <b>x</b> & Co');
    assert.equal(await head.locator('.fiche-location b').count(), 0);
    await p.page.keyboard.press('Escape');
    const other = await openSheetRaw(p, 2);
    assert.equal(await other.locator('.fiche-location').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi: an Evaluated offer without a dossier has « Refuser » (two steps, one Discarded request); with a dossier it stays in Décision only; none on a sent row', async () => {
  const p = await openCv({ docs: withApp(3, { status: 'Evaluated' }) });
  try {
    const dlg = await openSheetRaw(p, 3);
    assert.equal(await suivi(dlg).locator('#refuse').count(), 1);
    assert.equal(await dlg.locator('[data-block=decision]').count(), 0);
    assert.equal(await suivi(dlg).evaluate((e) => e.open), true);
    await dlg.locator('#refuse-btn').click();
    assert.equal(await dlg.locator('#refuse-confirm').isVisible(), true);
    await dlg.locator('#refuse-confirm').dblclick();
    await dlg.locator('#refuse .req-done').waitFor();
    await p.page.waitForTimeout(300);
    const st = (await requests(p)).filter((r) => r.type === 'status');
    assert.equal(st.length, 1);
    assert.deepEqual([st[0].ref, st[0].from_status, st[0].to_status], [3, 'Evaluated', 'Discarded']);
    await p.page.keyboard.press('Escape');
    const again = await openSheetRaw(p, 3);
    assert.equal(await again.locator('#refuse-btn').count(), 0, 'a pending refusal hides the button');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await openCv({});
  try {
    const withDossier = await openSheetRaw(q, 1);
    assert.equal(await withDossier.locator('#refuse').count(), 1);
    assert.equal(await withDossier.locator('[data-block=decision] #refuse').count(), 1);
    await q.page.keyboard.press('Escape');
    const sent = await openSheetRaw(q, 2);
    assert.equal(await sent.locator('#refuse').count(), 0);
  } finally { await q.close(); }
});

test('Suivi: a recorded confirmation opens the block on a reopened sheet', async () => {
  const p = await openCv({ docs: withApp(3, { status: 'Evaluated' }) });
  try {
    const dlg = await openSheetRaw(p, 3);
    await dlg.locator('#sent-btn').click();
    await dlg.locator('.sent-done').waitFor();
    await p.page.keyboard.press('Escape');
    const again = await openSheetRaw(p, 3);
    assert.equal(await suivi(again).evaluate((e) => e.open), true);
    assert.equal(await again.locator('#detail-pending').count(), 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('request labels: contacte, preparer and relance read in French, never « note »', async () => {
  const p = await open();
  try {
    await go(p, 'offres');
    const html = await p.page.evaluate(() => CapUI.rowParts.pendingHtml([
      { type: 'contacte', state: 'pending' }, { type: 'preparer', state: 'pending' }, { type: 'relance', state: 'rejected', reason: 'not sent yet' },
    ]));
    assert.match(html, /\(contact effectué\)/);
    assert.match(html, /\(préparation du dossier\)/);
    assert.match(html, /Demande refusée \(relance\) : not sent yet/);
    assert.doesNotMatch(html, /\(note\)/);
  } finally { await p.close(); }
});
