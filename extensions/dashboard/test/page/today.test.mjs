// Aujourd'hui (Task 8 of the refonte): the banner of soucis (CapSoucis), « Cette semaine » from snapshot.bilan, the two
// figures, the next interview (Outlook), the recruiters' answers (proposals) and the best offers; two columns from 900px.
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
// A proposals part of the same generation, listed in the meta.
function withProposals(docs, items) {
  const path = `snapshot/proposals-g${meta(docs).generation.replace(/\D/g, '')}-0`;
  docs[path] = { generation: meta(docs).generation, items };
  meta(docs).parts = [...meta(docs).parts, path];
  return docs;
}
const PROPOSALS = [
  { id: 'p-0123456789abcdef', ref: 2, company: 'Borealis', from_status: 'Applied', to_status: 'Interview', evidence: { from: 'rh@borealis.test', date: '2026-11-26', subject: 'Invitation à un entretien', excerpt: 'Pouvez-vous choisir un créneau ?' } },
  { id: 'p-fedcba9876543210', ref: 5, company: 'Echo Systems', from_status: 'Responded', to_status: 'Rejected', evidence: { from: 'jobs@echo.test', date: '2026-11-25', subject: 'Votre candidature', excerpt: 'Nous ne donnerons pas suite.' } },
];
const BILAN = { semaine: { vues: 200, gardees: 50, evaluees: 20, retenues: 4 }, dernier_passage: { at: '2026-11-27T06:12:00.000Z', vues: 40, gardees: 9, evaluees: 3, retenues: 2 } };
// The fixture snapshot with a week, no failure, kept offers to rank and (optionally) proposals.
function todayDocs({ bilan = BILAN, echecs = [], proposals = PROPOSALS } = {}) {
  const docs = structuredClone(DOCS);
  if (bilan === null) delete meta(docs).bilan; else meta(docs).bilan = bilan;
  meta(docs).routine = { ...meta(docs).routine, echecs };
  appsPart(docs).items.push(
    { num: 21, company: 'Kappa Conseil', role: 'Responsable produit', commune: 'Ville-Témoin', status: 'Evaluated', score: 4.6, tri: { verdict: 'garde', raison: null, par_candidat: false, at: '2026-11-26T06:10:00.000Z' } },
    { num: 22, company: 'Lambda', role: 'Cheffe de projet', status: 'Evaluated', score: 3.1, tri: null },
    { num: 23, company: 'Mu Industrie', role: 'Product Owner', status: 'Evaluated', score: 4.1, tri: null },
    { num: 24, company: 'Nu Services', role: 'Analyste', status: 'Evaluated', score: 4.9, tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-11-26T06:10:00.000Z' } },
  );
  if (proposals.length) withProposals(docs, proposals);
  return docs;
}

async function open(opts = {}) {
  const { docs = todayDocs(), mcp = {}, comments, device = PHONE, ...rest } = opts;
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS, ...mcp }, ...(comments ? { comments } : {}) };
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, device, fake, ...rest });
  p.page.setDefaultTimeout(5000);
  p.dialogs = [];
  p.page.on('dialog', (d) => { p.dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  await p.page.waitForFunction(() => document.querySelector('#screen-aujourdhui .screen-body')?.dataset.view === 'aujourdhui');
  return p;
}
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 80)));
const B = '#screen-aujourdhui .screen-body';
const blocks = (p) => p.page.locator(`${B} [data-block]`).evaluateAll((l) => l.map((e) => e.dataset.block));
const shot = async (p, name) => { if (SHOTS) await p.page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };
const reqs = (p) => p.page.evaluate(() => Object.entries(window.__fake.db.docs).filter(([k]) => k.startsWith('requests/')).map(([k, v]) => ({ id: k.slice(9), ...v })));

test('soucis orders by gravite and words titles exactly', async () => {
  const p = await openPage(browser, { url: server.url, now: NOW, manualStart: true, fake: { db: { docs: {} } } });
  try {
    const out = await p.page.evaluate(() => {
      const now = Date.parse('2026-11-27T10:00:00+01:00'); // Friday, 10:00 in Paris
      const snap = (routine, generated_at = '2026-11-27T09:00:00.000Z') => ({ generated_at, routine });
      const yesterday = { at: '2026-11-26T06:05:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }], heure: '07:00' };
      const pending = [
        { id: 'a', type: 'status', ref: 2, state: 'rejected', reason: 'statut déjà changé', applied_at: '2026-11-27T06:20:00.000Z', created_at: '2026-11-26T18:00:00.000Z' },
        { id: 'b', type: 'note', ref: 3, state: 'rejected', reason: 'trop ancien', applied_at: '2026-11-26T06:20:00.000Z', created_at: '2026-11-25T18:00:00.000Z' },
        { id: 'c', type: 'note', ref: 4, state: 'applied', reason: '', applied_at: '2026-11-27T06:20:00.000Z', created_at: '2026-11-26T18:00:00.000Z' },
      ];
      // the visit stored before this page session (CapData's visit_previous), known
      const visit = { visit_previous: { at: '2026-11-26T20:00:00.000Z' }, visit_previous_loaded: true };
      const all = CapSoucis.list({ snapshot: snap(yesterday, '2026-11-26T06:30:00.000Z'), pending, ...visit },
        { outlook: { calendar: { status: 'unavailable', reason: 'Outlook n\'est pas accessible depuis cet appareil.', code: null } }, wake: 'no_session' }, now);
      // a run this morning with a failure, everything else fine: one souci
      const morning = CapSoucis.list({ snapshot: snap({ at: '2026-11-27T06:12:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }, { etape: 'Suivi', cause: 'autre' }], heure: '07:00' }), pending: [pending[2]], ...visit },
        { outlook: { calendar: { status: 'ok' } }, wake: 'available' }, now);
      // before the routine's hour + 1 h, yesterday's run is not « n'a pas tourné », and its failures are not « ce matin »
      const early = CapSoucis.list({ snapshot: snap(yesterday), pending: [], ...visit }, { wake: 'available' }, Date.parse('2026-11-27T07:59:00+01:00'));
      const onTime = CapSoucis.list({ snapshot: snap(yesterday), pending: [], ...visit }, {}, Date.parse('2026-11-27T08:00:00+01:00')).map((s) => s.titre);
      // an old snapshot without routine, no visit ever stored: no routine souci, every rejected request counts; a transient Outlook error is no souci
      const old = CapSoucis.list({ snapshot: { generated_at: '2026-11-27T09:00:00.000Z' }, pending, visit_previous: null, visit_previous_loaded: true }, { outlook: { calendar: { status: 'error', code: 'upstream_error' } } }, now);
      // the visit not known yet: no refusal at all (no flicker); the current visit (just rewritten) is never the reference
      const unknown = CapSoucis.list({ snapshot: { generated_at: '2026-11-27T09:00:00.000Z' }, pending, visit: null, visit_previous: null, visit_previous_loaded: false }, {}, now);
      const rewritten = CapSoucis.list({ snapshot: { generated_at: '2026-11-27T09:00:00.000Z' }, pending, visit: { at: '2026-11-27T09:00:00.000Z' }, ...visit }, {}, now).map((s) => s.action);
      // ctx.since wins over visit_previous; an approval request is a souci
      const since = CapSoucis.list({ snapshot: { generated_at: '2026-11-27T09:00:00.000Z' }, pending, ...visit },
        { since: '2026-11-25T00:00:00.000Z', outlook: { calendar: { status: 'error', code: 'approval_required', canAuthorize: true } } }, now);
      return { all, morning, early, onTime, old, unknown, rewritten, since: since.map((s) => [s.gravite, s.titre]) };
    });
    assert.deepEqual(out.all.map((s) => [s.gravite, s.titre]), [
      [1, 'La routine n\'a pas tourné ce matin'],
      [1, 'Les données ont plus d\'un jour'],
      [2, 'Claude ne peut pas être réveillé depuis la page'],
      [2, 'Une demande a été refusée'],
      [3, 'Outlook n\'est pas connecté'],
    ]);
    assert.equal(out.all[3].action, 'statut déjà changé');
    assert.equal(out.all[4].action, 'Outlook n\'est pas accessible depuis cet appareil.');
    assert.deepEqual(out.all.map((s) => s.repair), ['routine_absente', 'donnees_anciennes', null, null, null]);
    for (const s of out.all) assert.ok(typeof s.action === 'string' && s.action.length > 0, s.titre);
    assert.deepEqual(out.morning, [{ gravite: 2, titre: 'La routine de ce matin a eu un souci', action: 'limite de débit', repair: 'routine_echec' }]);
    assert.deepEqual(out.early, []);
    assert.deepEqual(out.onTime, ['La routine n\'a pas tourné ce matin']);
    assert.deepEqual(out.old.map((s) => [s.titre, s.action]), [['Une demande a été refusée', 'statut déjà changé'], ['Une demande a été refusée', 'trop ancien']]);
    assert.deepEqual(out.unknown, []);
    assert.deepEqual(out.rewritten, ['statut déjà changé']);
    assert.deepEqual(out.since, [[2, 'Une demande a été refusée'], [2, 'Une demande a été refusée'], [3, 'Outlook n\'est pas connecté']]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('today shows week bars from bilan', async () => {
  const p = await open();
  try {
    await p.page.locator('#next-interview').waitFor();
    await settle(p);
    await shot(p, 'today-390');
    // top to bottom on a phone (no souci here: no banner)
    assert.deepEqual(await blocks(p), ['week', 'figures', 'interview', 'answers', 'offers']);
    const ys = await p.page.locator(`${B} [data-block]`).evaluateAll((l) => l.map((e) => e.getBoundingClientRect().top));
    assert.deepEqual([...ys].sort((a, b) => a - b), ys, 'shown in that order');
    const week = p.page.locator('#week');
    assert.equal(await week.locator('.group-title').innerText(), 'Cette semaine');
    const rows = await week.locator('.wk-row').evaluateAll((l) => l.map((r) => ({
      label: r.querySelector('.wk-label').textContent.trim(), n: r.querySelector('.wk-n').textContent.trim(),
      w: r.querySelector('.wk-fill').getBoundingClientRect().width / r.querySelector('.wk-track').getBoundingClientRect().width,
    })));
    assert.deepEqual(rows.map((r) => [r.label, r.n]), [['Annonces vues', '200'], ['Gardées au filtre', '50'], ['Évaluées en détail', '20'], ['Notées 4/5 ou plus', '4']]);
    for (const [r, want] of rows.map((r, i) => [r, [1, 0.25, 0.1, 0.02][i]])) assert.ok(Math.abs(r.w - want) < 0.01, `${r.label}: ${r.w}`);
    assert.equal(await week.locator('.wk-last').innerText(), 'Ce matin : 40 vues, 9 gardées, 3 évaluées, 2 à 4/5 ou plus.');
    // the two figures
    assert.deepEqual((await p.page.locator('#figures .fig').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim()), ['6 candidatures envoyées', '3 relances à faire']);
    // the next interview: the first Outlook event within 14 days, with day, hour, company
    const next = (await p.page.locator('#next-interview').innerText()).replace(/\s+/g, ' ');
    assert.match(next, /Prochain entretien/);
    assert.match(next, /Point avec Acme/);
    assert.match(next, /vendredi 27 novembre · 16:30 · Acme/);
    assert.doesNotMatch(next, /Foxtrot/);
    // the answers and the best offers: kept, Evaluated, 3 at most, by score (set aside and validated-or-not alike)
    assert.equal(await p.page.locator('#answers .group-title').innerText(), 'Réponses des recruteurs');
    assert.equal(await p.page.locator('#answers [data-proposal]').count(), 2);
    assert.equal(await p.page.locator('#top-offers .group-title').innerText(), 'Meilleures offres du moment');
    const top = await p.page.locator('#top-offers .row').evaluateAll((l) => l.map((r) => [r.dataset.open, r.querySelector('.row-title').textContent, r.querySelector('.pill').textContent]));
    assert.deepEqual(top, [['21', 'Responsable produit', '4,6'], ['1', 'Product Manager', '4,2'], ['23', 'Product Owner', '4,1']]);
    assert.ok(await p.page.locator('#top-offers .row[data-open="21"] .pill-good').count());
    // a row opens the offer's sheet
    await p.page.locator('#top-offers .row[data-open="21"]').click();
    await p.page.locator('#app-detail').waitFor();
    assert.equal(await p.page.locator('#app-detail .fiche-co').innerText(), 'Kappa Conseil');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('today without bilan hides the week block', async () => {
  const docs = todayDocs({ bilan: null, proposals: [] });
  delete meta(docs).kit; // an old snapshot: no bilan, no kit either
  const p = await open({ docs, mcp: { mode: 'null' } });
  try {
    await settle(p);
    const text = await p.page.locator(B).innerText();
    assert.equal(await p.page.locator('#week').count(), 0);
    assert.doesNotMatch(text, /Cette semaine|Ce matin/);
    // empty blocks are not shown either: no proposal, no calendar
    assert.equal(await p.page.locator('#answers, #next-interview').count(), 0);
    assert.doesNotMatch(text, /aucune information|Réponses des recruteurs|Prochain entretien/i);
    assert.deepEqual((await blocks(p)).filter((b) => b !== 'banner'), ['figures', 'offers']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a malformed bilan is no bilan
  const q = await open({ docs: todayDocs({ bilan: { semaine: { vues: '<b>x</b>' }, dernier_passage: null }, proposals: [] }) });
  try {
    await settle(q);
    assert.equal(await q.page.locator('#week').count(), 0);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
  // a week without a last run: the bars, no « Ce matin » line
  const r = await open({ docs: todayDocs({ bilan: { semaine: BILAN.semaine, dernier_passage: null }, proposals: [] }) });
  try {
    await r.page.locator('#week').waitFor();
    assert.equal(await r.page.locator('#week .wk-row').count(), 4);
    assert.equal(await r.page.locator('#week .wk-last').count(), 0);
    assert.deepEqual(r.errors, []);
  } finally { await r.close(); }
});

test('confirm proposal writes status request and handled', async () => {
  const p = await open();
  try {
    await p.page.locator('#answers').waitFor();
    await p.page.locator('#confirm-p-0123456789abcdef').click();
    await p.page.waitForFunction(() => !document.querySelector('[data-proposal="p-0123456789abcdef"]'));
    const rs = await reqs(p);
    assert.equal(rs.length, 1);
    assert.deepEqual({ type: rs[0].type, ref: rs[0].ref, to_status: rs[0].to_status, state: rs[0].state }, { type: 'status', ref: 2, to_status: 'Interview', state: 'pending' });
    const docs = await p.page.evaluate(() => window.__fake.db.docs);
    assert.ok(docs['handled/p-0123456789abcdef']);
    // the session is woken once, with the fixed text and the request id
    assert.deepEqual(await p.page.evaluate(() => window.__sent), [`Cap : nouvelle demande ${rs[0].id}`]);
    // « Ignorer »: handled only, no request, no wake; the group leaves with its last row
    await p.page.locator('#ignore-p-fedcba9876543210').click();
    await p.page.waitForFunction(() => !document.querySelector('#answers'));
    assert.equal((await reqs(p)).length, 1);
    assert.ok((await p.page.evaluate(() => window.__fake.db.docs))['handled/p-fedcba9876543210']);
    assert.equal((await p.page.evaluate(() => window.__sent)).length, 1);
    await settle(p);
    assert.equal(await p.page.locator('#answers').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no session to wake: one request all the same, and the page says when it will be done
  const q = await open({ comments: { can: 'no_session' } });
  try {
    await q.page.locator('#answers').waitFor();
    await q.page.locator('#confirm-p-0123456789abcdef').click();
    await q.page.locator('#toasts', { hasText: 'Ce sera fait à la routine de demain matin.' }).waitFor();
    assert.equal((await reqs(q)).length, 1);
    assert.deepEqual(await q.page.evaluate(() => window.__sent), []);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('a request refused since the stored visit shows in the banner, and stays after the visit is recorded', async () => {
  const docs = todayDocs({ proposals: [] });
  docs['settings/visite'] = { at: '2026-11-27T05:00:00.000Z' }; // 06:00 in Paris, before the routine applied the requests
  docs['requests/r-new'] = { type: 'status', ref: 2, from_status: 'Applied', to_status: 'Interview', created_at: '2026-11-26T18:00:00.000Z', state: 'rejected', reason: 'statut déjà changé', applied_at: '2026-11-27T06:20:00.000Z' };
  docs['requests/r-old'] = { type: 'note', ref: 3, note: 'x', created_at: '2026-11-26T03:00:00.000Z', state: 'rejected', reason: 'trop ancien', applied_at: '2026-11-27T04:00:00.000Z' };
  const p = await open({ docs });
  try {
    const banner = p.page.locator('#today-banner');
    await banner.waitFor();
    // the page records this visit (its fixed clock: 10:00 in Paris), which repaints
    await p.page.waitForFunction(() => window.__fake.db.docs['settings/visite'].at === '2026-11-27T09:00:00.000Z');
    await p.page.waitForFunction(() => CapData.getState().visit.at === '2026-11-27T09:00:00.000Z');
    await settle(p);
    assert.equal(await banner.locator('.banner-title').innerText(), 'Une demande a été refusée');
    // the company of the row, then the reason (not an apply-requests code: shown as written)
    assert.equal(await banner.locator('.banner-action').innerText(), 'Borealis : statut déjà changé');
    assert.equal(await banner.locator('.banner-more').count(), 0, 'the older refusal, before the stored visit, is not a souci');
    assert.doesNotMatch(await banner.innerText(), /trop ancien/);
    // a later state change (Outlook refetch) repaints: still there
    await p.page.evaluate(() => window.__mcpRefetch());
    await settle(p);
    assert.equal(await banner.locator('.banner-action').innerText(), 'Borealis : statut déjà changé');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a refusal in the banner reads « entreprise : raison », the reason in the page\'s words', async () => {
  const docs = todayDocs({ proposals: [] });
  docs['settings/visite'] = { at: '2026-11-27T05:00:00.000Z' };
  docs['requests/r-fr'] = { type: 'preparer', ref: 3, created_at: '2026-11-26T18:00:00.000Z', state: 'rejected', reason: 'dossier already prepared', applied_at: '2026-11-27T06:20:00.000Z' };
  docs['requests/r-url'] = { type: 'analyser', url: 'https://jobs.exemple.test/offre/5', created_at: '2026-11-26T18:00:00.000Z', state: 'rejected', reason: 'already in tracker', applied_at: '2026-11-27T06:10:00.000Z' };
  const p = await open({ docs });
  try {
    const banner = p.page.locator('#today-banner');
    await banner.waitFor();
    assert.equal(await banner.locator('.banner-action').innerText(), 'Cobalt SAS : dossier déjà prêt');
    await banner.locator('#soucis-more').click();
    assert.match(await banner.locator('#soucis-list').innerText(), /jobs\.exemple\.test : déjà dans ta liste/);
    assert.doesNotMatch(await banner.innerText(), /already/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no banner when all is well', async () => {
  const p = await open();
  try {
    await p.page.locator('#next-interview').waitFor();
    await p.page.waitForFunction(() => window.__calls.some((c) => c.fn === 'canSendToClaude'));
    await settle(p);
    assert.equal(await p.page.locator('#today-banner').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // the fixture's own failure this morning, plus a page that cannot wake Claude: the most serious first, the rest behind
  const q = await open({ docs: todayDocs({ echecs: [{ etape: 'Indeed', cause: 'limite de débit' }] }), comments: { nullNs: true } });
  try {
    const banner = q.page.locator('#today-banner');
    await q.page.locator('#today-banner .banner-more').waitFor();
    assert.deepEqual(await blocks(q).then((b) => b[0]), 'banner');
    assert.equal(await banner.locator('.banner-title').innerText(), 'La routine de ce matin a eu un souci');
    assert.equal(await banner.locator('.banner-action').innerText(), 'limite de débit');
    const more = banner.locator('.banner-more');
    assert.equal(await more.innerText(), 'Voir les 2 soucis');
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.equal(await banner.locator('.banner-list').isVisible(), false);
    await more.click();
    await banner.locator('.banner-list').waitFor();
    assert.equal(await banner.locator('.banner-more').getAttribute('aria-expanded'), 'true');
    assert.match(await banner.locator('.banner-list').innerText(), /Claude ne peut pas être réveillé depuis la page/);
    await shot(q, 'today-banner-390');
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('two columns at 1280px', async () => {
  const p = await open({ device: DESKTOP, docs: todayDocs({ echecs: [{ etape: 'Indeed', cause: 'limite de débit' }] }) });
  try {
    await p.page.locator('#next-interview').waitFor();
    await settle(p);
    await shot(p, 'today-1280');
    const cols = await p.page.locator(`${B} .today-col`).evaluateAll((l) => l.map((c) => ({
      col: c.dataset.col, blocks: [...c.querySelectorAll('[data-block]')].map((b) => b.dataset.block), r: c.getBoundingClientRect().toJSON(),
    })));
    assert.deepEqual(cols.map((c) => [c.col, c.blocks]), [['main', ['banner', 'answers', 'interview']], ['side', ['week', 'figures', 'offers']]]);
    assert.ok(cols[0].r.right <= cols[1].r.left, 'side by side');
    assert.ok(Math.abs(cols[0].r.top - cols[1].r.top) < 2, 'same top');
    assert.ok(cols[0].r.width > 300 && cols[1].r.width > 300);
    // back to a phone: one column, in the phone's order
    await p.page.setViewportSize(PHONE);
    await p.page.waitForFunction(() => !document.querySelector('#screen-aujourdhui .today-col'));
    assert.deepEqual(await blocks(p), ['banner', 'week', 'figures', 'interview', 'answers', 'offers']);
    const xs = await p.page.locator(`${B} [data-block]`).evaluateAll((l) => l.map((e) => Math.round(e.getBoundingClientRect().left)));
    assert.equal(new Set(xs).size, 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- Outlook on Aujourd'hui (carried from the old Accueil tests) ----

test('hostile Outlook text in the next interview is text, and a hostile link is not linked', async () => {
  const events = [
    { id: 'e-1', subject: 'Entretien Acme <script>alert(6)</script>', start: { dateTime: '2026-11-27T11:00:00', timeZone: '<img src=x onerror=alert(7)>' }, end: null, location: { displayName: '<img src=x onerror=alert(8)>' }, organizer: { emailAddress: { name: '<img src=x onerror=alert(9)>', address: 'rh@acme.fr' } }, webLink: 'javascript:alert(10)' },
  ];
  const p = await open({ mcp: { events } });
  try {
    await p.page.locator('#next-interview').waitFor();
    const box = p.page.locator('#next-interview');
    assert.match(await box.innerText(), /Entretien Acme <script>alert\(6\)<\/script>/);
    assert.equal(await p.page.locator(`${B} script, ${B} img, ${B} b`).count(), 0);
    assert.equal(await box.locator('a').count(), 0);
    assert.equal(await p.page.locator('a[href^="javascript"]').count(), 0);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // an https Outlook link opens in a new tab
  const q = await open();
  try {
    await q.page.locator('#next-interview').waitFor();
    await q.page.evaluate(() => { window.__fake.mcp.events = [{ id: 'evt-x', subject: 'Entretien Acme', start: { dateTime: '2026-11-28T10:00:00', timeZone: 'Europe/Paris' }, webLink: 'https://outlook.office365.com/calendar/item/evt-x' }]; window.__mcpRefetch(); });
    const a = q.page.locator('#next-interview a.row');
    await a.waitFor();
    assert.equal(await a.getAttribute('href'), 'https://outlook.office365.com/calendar/item/evt-x');
    assert.equal(await a.getAttribute('target'), '_blank');
  } finally { await q.close(); }
});

test('calendar waiting for approval: « Autoriser Outlook » in the interview block calls callTool once and fills it', async () => {
  const p = await open({ mcp: { byTool: { outlook_calendar_search: { mode: 'error', code: 'approval_required' } } } });
  try {
    const box = p.page.locator('#next-interview');
    const btn = box.locator('button', { hasText: 'Autoriser Outlook' });
    await btn.waitFor();
    assert.equal(await box.locator('.group-title').innerText(), 'Prochain entretien');
    // the banner says it too, as the least serious souci
    assert.match(await p.page.locator('#today-banner').innerText(), /Outlook n'est pas connecté/);
    const calls = () => p.page.evaluate(() => window.__calls.filter((c) => c.ns === 'mcp' && c.fn === 'callTool'));
    assert.equal((await calls()).length, 0, 'a watch never asks for approval');
    await btn.click();
    await box.locator('text=Point avec Acme').waitFor();
    const c = await calls();
    assert.equal(c.length, 1);
    assert.equal(c[0].args[1], 'outlook_calendar_search');
    assert.equal(await box.locator('button', { hasText: 'Autoriser Outlook' }).count(), 0);
    await settle(p);
    assert.equal(await p.page.locator('#today-banner').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- « Faire réparer » and « Réparations » ----
const CORRECTIONS = [
  { id: 'c-20261126-aaaa', at: '2026-11-26T08:00:00.000Z', souci: 'routine_echec', cause: 'limite de débit', type: 'code', etat: 'en_service', pr: 41, sha: 'abc1234', resume: 'Pause entre deux appels', rechute: false, pr_url: 'https://github.com/exemple/depot/pull/41' },
  { id: 'c-20261125-bbbb', at: '2026-11-25T08:00:00.000Z', souci: 'donnees_anciennes', cause: 'export', type: 'donnees', etat: 'en_service', pr: null, sha: null, resume: 'Export relancé', rechute: false, pr_url: null },
  { id: 'c-20261124-cccc', at: '2026-11-24T08:00:00.000Z', souci: 'routine_absente', cause: 'x', type: 'code', etat: 'a_valider', pr: 40, sha: null, resume: 'Horaire corrigé', rechute: false, pr_url: 'javascript:alert(1)' },
  { id: 'c-20261123-dddd', at: '2026-11-23T08:00:00.000Z', souci: 'routine_echec', cause: 'x', type: 'code', etat: 'annulee', pr: 39, sha: null, resume: 'Ancien essai', rechute: false, pr_url: null },
  { id: 'c-20261122-eeee', at: '2026-11-22T08:00:00.000Z', souci: 'routine_echec', cause: 'x', type: 'exterieur', etat: 'bloquee', pr: null, sha: null, resume: '<b>Service tiers</b>', rechute: false, pr_url: null },
];
const withCorrections = (docs, items) => { meta(docs).corrections = items; return docs; };

test('repair button only for repairable soucis', async () => {
  // a failure this morning: its souci is the headline, with the button, 44 px
  const p = await open({ docs: todayDocs({ echecs: [{ etape: 'Indeed', cause: 'limite de débit' }] }) });
  try {
    const btn = p.page.locator('#today-banner #repair-btn');
    await btn.waitFor();
    assert.equal(await btn.innerText(), 'Faire réparer');
    assert.ok((await btn.boundingBox()).height >= 44);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // only Outlook is wrong: a banner, no button
  const q = await open({ mcp: { mode: 'error', code: 'needs_reauth' } });
  try {
    await q.page.locator('#today-banner').waitFor();
    assert.equal(await q.page.locator('#today-banner .banner-title').innerText(), 'Outlook n\'est pas connecté');
    assert.equal(await q.page.locator('#repair-btn').count(), 0);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('repair writes depanner and wakes once', async () => {
  const p = await open({ docs: todayDocs({ echecs: [{ etape: 'Indeed', cause: 'limite de débit' }] }) });
  try {
    await p.page.locator('#repair-btn').click();
    await p.page.locator('#repair-line').waitFor();
    await p.page.waitForFunction(() => document.getElementById('repair-line')?.textContent === 'Envoyée à Claude');
    const rs = await reqs(p);
    assert.equal(rs.length, 1);
    assert.deepEqual({ type: rs[0].type, souci: rs[0].souci, state: rs[0].state }, { type: 'depanner', souci: 'routine_echec', state: 'pending' });
    assert.deepEqual(await p.page.evaluate(() => window.__sent), [`Cap : nouvelle demande ${rs[0].id}`]);
    // a repaint keeps the line, and no second button
    await p.page.evaluate(() => window.__mcpRefetch());
    await settle(p);
    assert.equal(await p.page.locator('#repair-btn').count(), 0);
    assert.equal(await p.page.locator('#repair-line').innerText(), 'Envoyée à Claude');
    assert.equal((await reqs(p)).length, 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('reparations group lists corrections with states', async () => {
  const p = await open({ docs: withCorrections(todayDocs(), CORRECTIONS) });
  try {
    const g = p.page.locator('#reparations');
    await g.waitFor();
    assert.equal((await blocks(p))[0], 'reparations', 'no banner here: the group comes first');
    assert.equal(await g.locator('.group-title').innerText(), 'Réparations');
    const rows = await g.locator('.repair-row').evaluateAll((l) => l.map((r) => [r.querySelector('.repair-t').textContent, r.querySelector('.repair-s').textContent]));
    assert.deepEqual(rows.map((r) => r[1].split(' · ')[1]), ['Réparé', 'Réparé', 'À valider', 'Annulée', 'Bloquée']);
    assert.equal(rows[0][0], 'Pause entre deux appels');
    assert.match(rows[0][1], /^\d{1,2} .+ · Réparé$/);
    assert.equal(rows[4][0], '<b>Service tiers</b>', 'hostile text is text');
    assert.equal(await g.locator('b').count(), 0);
    // the PR link only for a safe address
    const links = await g.locator('a').evaluateAll((l) => l.map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel]));
    assert.deepEqual(links, [['Voir la correction', 'https://github.com/exemple/depot/pull/41', '_blank', 'noopener']]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('annuler only on code en_service', async () => {
  const p = await open({ docs: withCorrections(todayDocs(), CORRECTIONS) });
  try {
    await p.page.locator('#reparations').waitFor();
    const btns = await p.page.locator('#reparations [data-annuler]').evaluateAll((l) => l.map((b) => [b.textContent, b.dataset.annuler]));
    assert.deepEqual(btns, [['Annuler', 'c-20261126-aaaa']]);
    assert.ok((await p.page.locator('#reparations [data-annuler]').boundingBox()).height >= 44);
    await p.page.locator('#reparations [data-annuler]').click();
    await p.page.waitForFunction(() => /Envoyée à Claude/.test(document.getElementById('annuler-line-c-20261126-aaaa')?.textContent || ''));
    const rs = await reqs(p);
    assert.equal(rs.length, 1);
    assert.deepEqual({ type: rs[0].type, state: rs[0].state }, { type: 'annuler_correction', state: 'pending' });
    const doc = await p.page.evaluate(() => Object.values(window.__fake.db.docs).find((d) => d.type === 'annuler_correction'));
    assert.equal(doc.id, 'c-20261126-aaaa');
    assert.equal((await p.page.evaluate(() => window.__sent)).length, 1);
    assert.equal(await p.page.locator('#reparations [data-annuler]').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no reparations group without corrections', async () => {
  for (const items of [undefined, [], [{ id: 'c-20261126-zzzz', etat: 'inconnu', resume: 'x' }, null, 'x']]) {
    const docs = todayDocs();
    if (items !== undefined) meta(docs).corrections = items;
    const p = await open({ docs });
    try {
      await p.page.locator('#next-interview').waitFor();
      await settle(p);
      assert.equal(await p.page.locator('#reparations').count(), 0);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

// ---- F5: a souci already repaired since the routine noted it ----
const REPAIRED = 'Réparé, vérifié à la prochaine routine';
const fix = (extra = {}) => ({ id: 'c-20261127-ffff', at: '2026-11-27T07:30:00.000Z', souci: 'routine_echec', cause: 'limite de débit', type: 'code', etat: 'en_service', pr: 42, sha: 'abc1234', resume: 'Pause entre deux appels', rechute: false, pr_url: null, ...extra });

test('soucis: a souci repaired after the routine run reads « Réparé, vérifié à la prochaine routine », with nothing to ask', async () => {
  const p = await openPage(browser, { url: server.url, now: NOW, manualStart: true, fake: { db: { docs: {} } } });
  try {
    const out = await p.page.evaluate((fixes) => {
      const now = Date.parse('2026-11-27T10:00:00+01:00');
      const routine = { at: '2026-11-27T06:12:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }], heure: '07:00' };
      const first = (corrections) => CapSoucis.list({ snapshot: { generated_at: '2026-11-27T09:00:00.000Z', routine, corrections } }, {}, now)[0];
      return Object.fromEntries(Object.entries(fixes).map(([k, c]) => [k, first(c)]));
    }, {
      repaired: [fix()],
      before: [fix({ at: '2026-11-27T06:00:00.000Z' })], // repaired before this run noted the failure: the failure is new
      waiting: [fix({ etat: 'a_valider' })],
      other: [fix({ souci: 'donnees_anciennes' })],
      none: undefined,
      hostile: [null, 'x', { souci: 'routine_echec', etat: 'en_service', at: 'pas une date' }],
    });
    assert.deepEqual(out.repaired, { gravite: 2, titre: 'La routine de ce matin a eu un souci', action: REPAIRED, repair: null });
    for (const k of ['before', 'waiting', 'other', 'none', 'hostile']) {
      assert.deepEqual(out[k], { gravite: 2, titre: 'La routine de ce matin a eu un souci', action: 'limite de débit', repair: 'routine_echec' }, k);
    }
  } finally { await p.close(); }
});

test('repaired souci: the banner says so and hides « Faire réparer »; a new failure brings the button back', async () => {
  const p = await open({ docs: todayDocs({ echecs: [{ etape: 'Indeed', cause: 'limite de débit' }] }) });
  // a new generation of the snapshot, with meta changed by `patch`
  const sync = (patch) => p.page.evaluate(async (pt) => {
    const db = await claude.use('db');
    const gen = pt.gen;
    const m = structuredClone(window.__fake.db.docs['snapshot/meta']);
    for (const path of m.parts) {
      const part = structuredClone(window.__fake.db.docs[path]);
      part.generation = gen;
      await db.doc(path).set(part);
    }
    await db.doc('snapshot/meta').set({ ...m, ...pt.meta, generation: gen });
  }, patch);
  try {
    await p.page.locator('#repair-btn').click();
    await p.page.waitForFunction(() => document.getElementById('repair-line')?.textContent === 'Envoyée à Claude');
    // the session repaired it: the souci stays in the banner as repaired, no button and no stale request line
    await sync({ gen: '2026-11-27T09:01:00.000Z', meta: { corrections: [fix()] } });
    await p.page.locator('#today-banner .banner-action', { hasText: REPAIRED }).waitFor();
    assert.equal(await p.page.locator('#repair-btn').count(), 0);
    assert.equal(await p.page.locator('#repair-line').count(), 0);
    // the next run fails again, after the repair: « Faire réparer » again, not the old « Envoyée à Claude »
    await sync({ gen: '2026-11-27T09:02:00.000Z', meta: { routine: { at: '2026-11-27T08:40:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }], heure: '07:00' } } });
    await p.page.locator('#repair-btn').waitFor();
    assert.equal(await p.page.locator('#today-banner .banner-action').innerText(), 'limite de débit');
    assert.equal(await p.page.locator('#repair-line').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});
