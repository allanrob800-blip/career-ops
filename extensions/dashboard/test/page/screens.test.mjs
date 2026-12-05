// Accueil, Offres and Suivi on the fixture snapshot (and an empty db), plus the application sheet (Espace CV, CV viewer)
// opened through CapApp.openApp. The open palette, the search buttons and the home Outlook failure rows are in layout and touch targets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, EMAILS, EVENTS, NOW } from './fixtures.mjs';

const SHOTS = join(tmpdir(), 'cap-shots');
const SCREENS = ['accueil', 'offres'];
const OUTLOOK = ['suivi']; // needs a delivered Outlook section before it is measured
const ALL = [...SCREENS, ...OUTLOOK];
const EVERY = ALL;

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
  await p.page.waitForFunction(([sel, v, o]) => {
    const el = document.querySelector(sel);
    return el?.dataset.view === v && (!o || el.dataset.outlook === 'ok');
  }, [body(name), view, view === name && OUTLOOK.includes(name)]);
  await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test('Accueil: no greeting; « Aujourd\'hui » holds only the non-empty lists in order; no ring or mini-week', async () => {
  const p = await open({ hash: 'accueil' });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#interviews'));
    assert.equal((await p.page.locator('#h-accueil').innerText()).trim(), 'Accueil');
    assert.equal(await p.page.locator('.home-greet, #greeting').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /Bonjour Camille|Bon après-midi|Bonsoir/); // « Bonjour, » opens a follow-up text
    // fixture: Acme is a ready dossier to read; Borealis, Echo and Foxtrot are due follow-ups; three events in the next 14 days
    assert.equal(await p.page.locator('#today-title').innerText(), 'Aujourd\'hui');
    assert.deepEqual(await p.page.locator('#today > section').evaluateAll((l) => l.map((e) => e.id)), ['to-review', 'followups', 'interviews']);
    assert.deepEqual(await p.page.locator('#today > section h3').allInnerTexts(), ['À relire', 'Relances', 'Entretiens à venir']);
    assert.match(await p.page.locator('#followups').innerText(), /Borealis/);
    assert.match(await p.page.locator('#sync-note').innerText(), /Synchronisé/);
    assert.equal(await p.page.locator('#goal-ring, #goal-count, .mini-week, .hero, .quick, .agenda').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /objectif|Taux de réponse|7 prochains jours/i);
    assert.equal(await p.page.evaluate(() => typeof globalThis.CapCharts), 'undefined');
    assert.equal(await p.page.locator('script[src*="charts"]').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil « À relire »: oldest posting first (unknown age last), age badges red only past 21 days on a publication date, « prêt depuis » orange past 3 days', async () => {
  const docs = structuredClone(DOCS);
  const ready = (prepared_at, extra = {}) => ({ ...dossierOf(1), prepared_at, letter_state: 'prete', has_why: false, ...extra });
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, posted: { on: '2026-11-02', basis: 'publiee', days: 25 }, dossier: ready('2026-11-26T08:00:00Z') });
  patchApp(docs, 4, { status: 'Evaluated', applied_on: null, posted: { on: '2026-11-26', basis: 'vue', days: 1 }, dossier: ready('2026-11-20T08:00:00Z') });
  patchApp(docs, 5, { status: 'Evaluated', applied_on: null, posted: { on: '2026-12-30', basis: 'publiee', days: -33 }, dossier: ready('2026-11-24T08:00:00Z') }); // a date in the future: unknown
  patchApp(docs, 6, { status: 'Evaluated', applied_on: null, posted: null, dossier: ready('2026-11-25T08:00:00Z') });
  patchApp(docs, 7, { status: 'Evaluated', applied_on: null, posted: { on: '2026-10-01', basis: 'publiee', days: 57 }, dossier: ready('2026-11-01T08:00:00Z', { validated_at: '2026-11-26T09:00:00Z' }) }); // validated: in « À envoyer »
  patchApp(docs, 8, { status: 'Evaluated', applied_on: null, posted: { on: '2026-10-01', basis: 'publiee', days: 57 }, dossier: ready('2026-11-01T08:00:00Z', { retouche_pending: true }) }); // retouche asked for
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    const rows = p.page.locator('#to-review [data-review]');
    assert.deepEqual(await rows.evaluateAll((l) => l.map((r) => r.dataset.review)), ['3', '1', '4', '5', '6']);
    const flags = (n) => rows.locator(`xpath=self::*[@data-review="${n}"]`).evaluate((r) => ({
      age: r.querySelector('.age-badge')?.textContent.trim() ?? null,
      late: !!r.querySelector('.age-badge.badge-late'),
      ready: r.querySelector('.ready-badge')?.textContent.trim() ?? null,
      warn: !!r.querySelector('.ready-badge.badge-warn'),
    }));
    assert.deepEqual(await flags(3), { age: 'annonce de 25 jours', late: true, ready: 'prêt depuis 1 jour', warn: false });
    assert.deepEqual(await flags(1), { age: 'annonce de 9 jours', late: false, ready: 'prêt depuis 6 jours', warn: true });
    assert.deepEqual(await flags(4), { age: 'vue le 26 nov.', late: false, ready: 'prêt depuis 7 jours', warn: true });
    assert.equal((await flags(5)).age, null, 'a future posting date gives no badge');
    assert.equal((await flags(6)).age, null);
    assert.equal((await flags(5)).late, false);
    // red is a real alert colour, not the accent
    const colours = await p.page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--alert)';
      document.body.append(probe);
      const alert = getComputedStyle(probe).color;
      probe.style.color = 'var(--acc-ink)';
      const acc = getComputedStyle(probe).color;
      probe.remove();
      return { alert, acc, late: getComputedStyle(document.querySelector('.age-badge.badge-late')).color, warn: getComputedStyle(document.querySelector('.ready-badge.badge-warn')).color, w: getComputedStyle(document.documentElement).getPropertyValue('--warn') };
    });
    assert.equal(colours.late, colours.alert);
    assert.notEqual(colours.late, colours.acc);
    assert.equal(await p.page.locator('#to-send [data-send]').evaluateAll((l) => l.map((r) => r.dataset.send)).then((v) => v.join()), '7');
    assert.equal(await p.page.locator('#to-review [data-review="8"]').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: a row opens the offer\'s sheet', async () => {
  const p = await open();
  try {
    await go(p, 'accueil');
    await p.page.locator('#to-review [data-review="1"] [data-open]').click();
    const dlg = p.page.locator('.dlg[role=dialog][aria-modal=true]');
    await dlg.waitFor();
    assert.match(await p.page.locator('.dlg-title').innerText(), /Acme/);
    assert.equal(await dlg.locator('.cv-space').count(), 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: nothing to do today gives no « Aujourd\'hui » block, no greeting and no « Rien à faire »', async () => {
  const docs = structuredClone(DOCS);
  docs['snapshot/meta'].followups_due = [];
  patchApp(docs, 1, { dossier: { ...dossierOf(1), state: 'a_refaire' } });
  const p = await open({ docs, mcp: { events: [{ moreResults: false }], emails: [{ moreResults: false }] } });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#screen-accueil #figures'));
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.locator('#today, #today-title, .home-greet, .home-calm').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /Aujourd'hui|Rien à faire|Bonjour/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// « Réponses à traiter » left with « Marquer comme traité »: nothing could lower its count. New e-mails are on the Suivi
// cards and the morning screen; the handled/ store is still read there (outlook tests).
test('Accueil: no « Réponses à traiter » line, even with unhandled e-mails; À confirmer sits between Relances and Entretiens', async () => {
  // fixture: two unhandled job e-mails (Acme, and one of no company), plus a proposal to confirm
  const p = await open({ docs: withProposals([proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview')]) });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#interviews'));
    await p.page.waitForFunction(() => CapOutlook.getState().messages.filter((m) => !m.handled).length === 2); // the mail is delivered
    await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.deepEqual(await p.page.locator('#today > section').evaluateAll((l) => l.map((e) => e.id)), ['to-review', 'followups', 'to-confirm', 'interviews']);
    assert.equal(await p.page.locator('#to-handle, [data-count=messages]').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /à traiter|Réponses à traiter/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: unhandled e-mails alone give no « Aujourd\'hui » block and no « Rien à faire pour l\'instant »', async () => {
  const docs = structuredClone(DOCS);
  docs['snapshot/meta'].followups_due = [];
  patchApp(docs, 1, { dossier: { ...dossierOf(1), state: 'a_refaire' } });
  const p = await open({ docs, mcp: { events: [{ moreResults: false }] } });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#screen-accueil #figures') && CapOutlook.getState().messages.length === 2);
    await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await p.page.locator('#today, #to-handle, .home-calm').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /Rien à faire|à traiter/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil « Entretiens à venir »: the next 14 days only, soonest first, hostile values as text', async () => {
  const events = [
    { id: 'e-late', subject: 'Entretien trop loin', start: { dateTime: '2026-12-20T10:00:00', timeZone: 'Europe/Paris' }, end: { dateTime: '2026-12-20T11:00:00', timeZone: 'Europe/Paris' } },
    { id: 'e-past', subject: 'Entretien déjà passé', start: { dateTime: '2026-11-24T10:00:00', timeZone: 'Europe/Paris' }, end: { dateTime: '2026-11-24T11:00:00', timeZone: 'Europe/Paris' } },
    { id: 'e-later', subject: 'Entretien <img src=x onerror=alert(1)>', start: { dateTime: '2026-12-08T09:00:00', timeZone: 'Europe/Paris' }, end: { dateTime: '2026-12-08T09:30:00', timeZone: 'Europe/Paris' }, webLink: 'javascript:alert(2)' },
    { id: 'e-edge', subject: 'Entretien dernier jour', start: { dateTime: '2026-12-11T16:00:00', timeZone: 'Europe/Paris' }, end: { dateTime: '2026-12-11T17:00:00', timeZone: 'Europe/Paris' }, webLink: 'https://outlook.office365.com/calendar/item/e-edge' },
    { id: 'e-soon', subject: 'Entretien Foxtrot', start: { dateTime: '2026-11-30T14:00:00', timeZone: 'Europe/Paris' }, end: { dateTime: '2026-11-30T15:00:00', timeZone: 'Europe/Paris' }, location: 'Visio Teams', webLink: 'https://outlook.office365.com/calendar/item/e-soon' },
    { moreResults: false },
  ];
  const p = await open({ mcp: { events } });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#interviews'));
    const rows = p.page.locator('#interviews [data-interview]');
    assert.equal(await rows.count(), 3);
    const t = await rows.allInnerTexts();
    assert.match(t[0], /Entretien Foxtrot/);
    assert.match(t[0], /lundi 30 novembre/);
    assert.match(t[0], /14:00 – 15:00/);
    assert.match(t[0], /Visio Teams/);
    assert.match(t[1], /<img src=x onerror=alert\(1\)>/);
    assert.match(t[2], /dernier jour/);
    assert.doesNotMatch(await p.page.locator('#interviews').innerText(), /trop loin|déjà passé/);
    assert.equal(await p.page.locator('#interviews img, #interviews script').count(), 0);
    assert.equal(await p.page.locator('#interviews a[href^="javascript"]').count(), 0);
    assert.equal(await rows.nth(0).locator('a[href^="https://outlook.office365.com/"]').count(), 1);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- Task 11: Accueil as a dashboard (freshness and banner, four figures, replies bar, today, best offers) ----
// The fixture's routine ran at 07:12 Paris on the fixture day (06:12Z) with one failure (Indeed, limite de débit);
// the page's clock is NOW, 10:00 Paris.
const withRoutine = (routine, docs = structuredClone(DOCS)) => {
  if (routine === undefined) delete docs['snapshot/meta'].routine; else docs['snapshot/meta'].routine = routine;
  return docs;
};
// Extra fictitious rows, added to the first apps part.
const addApps = (docs, rows) => {
  const k = Object.keys(docs).find((x) => x.startsWith('snapshot/apps-'));
  docs[k].items.push(...rows.map((r) => ({ company: `Société ${r.num}`, role: 'Chargée d\'affaires', url: null, score: null, date: '2026-11-20', report_num: null, applied_on: null, tri: null, dossier: null, ...r })));
  return docs;
};
const homeOrder = (p) => p.page.locator('.home > *').evaluateAll((l) => l.map((e) => e.id).filter(Boolean));
const figs = (p) => p.page.locator('#figures [data-fig]').evaluateAll((l) => l.map((a) => [a.dataset.fig, a.querySelector('.fig-n').textContent.trim(), a.querySelector('.fig-l').textContent.trim()]));

test('Accueil: « Mis à jour aujourd\'hui à 7 h 12 », then the orange banner (role=status) with the failure\'s exact text, at the top', async () => {
  const p = await open();
  try {
    await go(p, 'accueil');
    await p.page.locator('#routine-banner').waitFor();
    assert.equal((await p.page.locator('#fresh').innerText()).trim(), 'Mis à jour aujourd\'hui à 7 h 12');
    const banner = p.page.locator('#routine-banner');
    assert.equal(await banner.getAttribute('role'), 'status');
    assert.deepEqual((await banner.locator('p').allInnerTexts()).map((t) => t.trim()), ['La routine de ce matin a échoué : Indeed, limite de débit']);
    const order = await homeOrder(p);
    assert.deepEqual(order.slice(0, 2), ['fresh', 'routine-banner']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil banner: a routine from yesterday at 10:00 → « n\'a pas tourné »; today without failure → no banner; never before heure + 2 h', async () => {
  const banner = (p) => p.page.locator('#routine-banner');
  // yesterday's run, 10:00 Paris today (past 07:00 + 2 h)
  const late = await open({ docs: withRoutine({ at: '2026-11-26T06:12:00.000Z', echecs: [], heure: '07:00' }) });
  try {
    await go(late, 'accueil');
    await banner(late).waitFor();
    assert.equal((await late.page.locator('#fresh').innerText()).trim(), 'Mis à jour hier à 7 h 12');
    assert.equal(await banner(late).getAttribute('role'), 'status');
    assert.deepEqual((await banner(late).locator('p').allInnerTexts()).map((t) => t.trim()), ['La routine de ce matin n\'a pas tourné']);
    assert.deepEqual(late.errors, []);
  } finally { await late.close(); }
  // today's run, no failure
  const ok = await open({ docs: withRoutine({ at: '2026-11-27T06:12:00.000Z', echecs: [], heure: '07:00' }) });
  try {
    await go(ok, 'accueil');
    await ok.page.locator('#fresh').waitFor();
    assert.equal((await ok.page.locator('#fresh').innerText()).trim(), 'Mis à jour aujourd\'hui à 7 h 12');
    assert.equal(await banner(ok).count(), 0);
  } finally { await ok.close(); }
  // yesterday's run, but the routine is due at 09:30: no banner before 11:30; an older run reads « le 24 nov. à … »
  const early = await open({ docs: withRoutine({ at: '2026-11-24T17:05:00.000Z', echecs: [], heure: '09:30' }) });
  try {
    await go(early, 'accueil');
    await early.page.locator('#fresh').waitFor();
    assert.equal((await early.page.locator('#fresh').innerText()).trim(), 'Mis à jour le 24 nov. à 18 h 05');
    assert.equal(await banner(early).count(), 0);
  } finally { await early.close(); }
  // the same at 08:30 with the default hour: still before 09:00
  const morning = await open({ docs: withRoutine({ at: '2026-11-26T06:12:00.000Z', echecs: [], heure: '07:00' }), now: '2026-11-27T08:30:00+01:00' });
  try {
    await go(morning, 'accueil');
    await morning.page.locator('#fresh').waitFor();
    assert.equal(await banner(morning).count(), 0);
  } finally { await morning.close(); }
});

test('Accueil banner: one line per failure, values as text; no routine in the snapshot (older export) → no freshness line and no banner', async () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const two = await open({ docs: withRoutine({ at: '2026-11-27T06:12:00.000Z', echecs: [{ etape: 'Indeed', cause: 'limite de débit' }, { etape: hostile, cause: 'délai dépassé' }], heure: '07:00' }) });
  try {
    await go(two, 'accueil');
    await two.page.locator('#routine-banner').waitFor();
    assert.deepEqual((await two.page.locator('#routine-banner p').allInnerTexts()).map((t) => t.trim()), [
      'La routine de ce matin a échoué : Indeed, limite de débit',
      `La routine de ce matin a échoué : ${hostile}, délai dépassé`,
    ]);
    assert.equal(await two.page.locator('#routine-banner img').count(), 0);
    await two.page.waitForTimeout(100);
    assert.deepEqual(two.dialogs, []);
    assert.deepEqual(two.errors, []);
  } finally { await two.close(); }
  for (const routine of [undefined, { at: null, echecs: [], heure: '07:00' }]) {
    const p = await open({ docs: withRoutine(routine) });
    try {
      await go(p, 'accueil');
      await p.page.locator('#figures').waitFor();
      assert.equal(await p.page.locator('#fresh, #routine-banner').count(), 0);
      assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /Mis à jour|routine/);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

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

test('Accueil figures: À décider, Envoyées, Réponses, Refus count exactly the fixture rows; the replies bar splits what was sent, with its legend', async () => {
  const p = await open({ docs: dashboardDocs() });
  try {
    await go(p, 'accueil');
    await p.page.locator('#figures').waitFor();
    // À décider: 1, 8 (no verdict) and 13; not 11 (validated), 3 (to check) nor 9 (set aside)
    // Envoyées: 2, 4, 5, 6, 10, 12 (not 7, Rejected) · Réponses: 4, 5, 6 · Refus: 7
    assert.deepEqual(await figs(p), [['decider', '3', 'à décider'], ['envoyees', '6', 'envoyées'], ['reponses', '3', 'réponses'], ['refus', '1', 'refus']]);
    assert.equal(await p.page.locator('#figures [data-fig=decider]').getAttribute('href'), '#offres');
    for (const k of ['envoyees', 'reponses', 'refus']) assert.equal(await p.page.locator(`#figures [data-fig=${k}]`).getAttribute('href'), '#suivi');
    // bar: no reply 2, 10 · ongoing 5, 6 · refusal 7 · offer 4, 12
    assert.equal(await p.page.locator('#replies-bar-title').innerText(), 'Réponses à tes candidatures'); // no total: it would contradict Envoyées (6)
    const seg = await p.page.locator('#replies-bar .rbar-seg').evaluateAll((l) => l.map((s) => [s.dataset.part, s.style.flexGrow]));
    assert.deepEqual(seg, [['attente', '2'], ['cours', '2'], ['refus', '1'], ['offre', '2']]);
    assert.deepEqual((await p.page.locator('#replies-bar .rbar-legend li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['Sans réponse 2', 'En cours 2', 'Refus 1', 'Offre 2']);
    // today: « À vérifier (1) » leads to Offres; best offers: 11, 1, 13 (not 8, fourth)
    assert.equal(await p.page.locator('#to-check').getByRole('link', { name: 'À vérifier (1)', exact: true }).count(), 1);
    assert.equal(await p.page.locator('#to-check a').getAttribute('href'), '#offres');
    assert.equal(await p.page.locator('#top-offers-title').innerText(), 'Les plus intéressantes');
    assert.deepEqual(await p.page.locator('#top-offers [data-open]').evaluateAll((l) => l.map((b) => b.dataset.open)), ['11', '1', '13']);
    assert.match((await p.page.locator('#top-offers [data-open="11"]').innerText()).replace(/\s+/g, ' '), /Horizon Conseil.*Ingénieure commerciale · Bourg-Exemple.*4,6/);
    assert.deepEqual(await homeOrder(p), ['fresh', 'routine-banner', 'figures', 'replies-bar', 'today', 'top-offers', 'sync-note']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil figures: À décider opens Offres on « À décider »; Réponses opens Suivi with its filter asked for; a best offer opens its sheet', async () => {
  const p = await open({ docs: dashboardDocs() });
  try {
    await go(p, 'accueil');
    await p.page.locator('#figures [data-fig=decider]').click();
    await p.page.waitForFunction(() => location.hash === '#offres' && document.querySelector('#screen-offres .fchip'));
    assert.equal(await p.page.locator('.fchip[data-chip=decider]').getAttribute('aria-pressed'), 'true'); // not the default « Prêtes »
    await go(p, 'accueil');
    await p.page.locator('#figures [data-fig=reponses]').click();
    // Suivi's render reads the request once and deletes it: wait for that end state, never the transient value.
    await p.page.waitForFunction(() => location.hash === '#suivi' && !('suiviFilter' in CapUI.intent)
      && document.querySelector('#screen-suivi .screen-body')?.dataset.view === 'suivi');
    assert.equal(await p.page.locator('#screen-suivi [data-filter=tout]').getAttribute('aria-pressed'), 'true');
    await go(p, 'accueil');
    await p.page.locator('#top-offers [data-open="11"]').click();
    await p.page.locator('#app-detail').waitFor();
    assert.match(await p.page.locator('.dlg-title').innerText(), /Horizon Conseil/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: nothing sent → neither the bar nor the sent figures; once one is sent, Envoyées, Réponses and Refus show even at 0', async () => {
  const none = structuredClone(DOCS);
  for (const n of [2, 3, 4, 5, 6, 7]) patchApp(none, n, { status: 'Evaluated', applied_on: null, tri: { verdict: 'garde', raison: null, par_candidat: false, at: '2026-11-26T06:10:00.000Z' } });
  const p = await open({ docs: none });
  try {
    await go(p, 'accueil');
    await p.page.locator('#figures').waitFor();
    assert.deepEqual((await figs(p)).map(([k]) => k), ['decider']);
    assert.equal(await p.page.locator('#replies-bar, [data-fig=envoyees], [data-fig=reponses], [data-fig=refus]').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /candidatures|envoyées/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const one = structuredClone(none);
  patchApp(one, 2, { status: 'Applied', applied_on: '2026-11-10', tri: null });
  const q = await open({ docs: one });
  try {
    await go(q, 'accueil');
    await q.page.locator('#replies-bar').waitFor();
    assert.deepEqual((await figs(q)).slice(1), [['envoyees', '1', 'envoyée'], ['reponses', '0', 'réponse'], ['refus', '0', 'refus']]);
    assert.equal(await q.page.locator('#replies-bar-title').innerText(), 'Réponses à ta candidature');
    assert.deepEqual((await q.page.locator('#replies-bar .rbar-legend li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()), ['Sans réponse 1']);
    assert.equal(await q.page.locator('#replies-bar .rbar-seg').count(), 1);
  } finally { await q.close(); }
  // nothing to decide either: no figures block at all
  const empty = structuredClone(none);
  for (const n of [1, 2, 3, 4, 5, 6, 7]) patchApp(empty, n, { tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-11-26T06:10:00.000Z' } });
  const r = await open({ docs: empty });
  try {
    await go(r, 'accueil');
    await r.page.locator('#sync-note').waitFor();
    assert.equal(await r.page.locator('#figures').count(), 0);
  } finally { await r.close(); }
});

test('Accueil: no empty block has a title in the DOM (full fixture and a base with nothing to show)', async () => {
  const titled = () => [...document.querySelectorAll('.home :is(h2, h3)')].map((h) => {
    const box = h.closest('section') || h.parentElement;
    return { t: h.textContent.trim(), items: box.querySelectorAll('li, .rbar-seg').length };
  });
  const full = await open({ docs: dashboardDocs() });
  try {
    await go(full, 'accueil');
    await full.page.waitForFunction(() => document.querySelector('#interviews'));
    const t = await full.page.evaluate(titled);
    assert.ok(t.length >= 6, JSON.stringify(t));
    assert.deepEqual(t.filter((x) => !x.items), []);
  } finally { await full.close(); }
  const docs = withRoutine(undefined);
  docs['snapshot/meta'].followups_due = [];
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) patchApp(docs, n, { status: 'Evaluated', applied_on: null, dossier: null, tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-11-26T06:10:00.000Z' } });
  const bare = await open({ docs, mcp: { events: [{ moreResults: false }], emails: [{ moreResults: false }] } });
  try {
    await go(bare, 'accueil');
    await bare.page.locator('#sync-note').waitFor();
    await bare.page.waitForTimeout(150);
    assert.deepEqual(await bare.page.evaluate(titled), []);
    assert.equal(await bare.page.locator('#figures, #replies-bar, #today, #top-offers, #fresh, #routine-banner, .home-calm, .home-greet').count(), 0);
    assert.deepEqual(bare.errors, []);
  } finally { await bare.close(); }
});

test('hostile company name renders as text everywhere, no img, no dialog', async () => {
  const p = await open();
  try {
    for (const s of ALL) {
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
    await go(p, 'accueil');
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

test('Offres: the palette\'s offer query (and Accueil\'s « À vérifier ») opens the group that holds the row', async () => {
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
    // Accueil's « À vérifier (n) » link
    await go(p, 'accueil');
    await p.page.locator('#to-check a').click();
    await p.page.waitForFunction(() => location.hash === '#offres' && document.querySelector('#grp-verifier-btn')?.getAttribute('aria-expanded') === 'true');
    assert.ok(await p.page.locator('#grp-verifier').isVisible());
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

test('empty database: every screen shows its French empty state (#suivi, nothing sent, shows Accueil\'s), no console error', async () => {
  const p = await open({ docs: {} });
  try {
    const expect = { accueil: /synchronisation/, offres: /Aucune offre/ };
    for (const s of SCREENS) {
      await go(p, s, 'gate-empty');
      const e = p.page.locator(`${body(s)} .empty`);
      assert.ok(await e.isVisible(), s);
      assert.match(await e.innerText(), expect[s]);
    }
    await p.page.evaluate(() => { location.hash = 'suivi'; });
    await p.page.waitForFunction(() => location.hash === '#accueil' && !document.getElementById('screen-accueil').hidden);
    assert.ok(await p.page.locator(`${body('accueil')} .empty`).isVisible());
    assert.equal(await p.page.locator('#screen-suivi').isVisible(), false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('accent tokens keep AA contrast for text and filled surfaces (5 accents x light/dark)', async () => {
  for (const theme of ['light', 'dark']) {
    const p = await open({ theme, docs: {} });
    try {
      const res = await p.page.evaluate(() => {
        const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = '#000'; cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255); };
        const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
        document.documentElement.style.transition = 'none'; // read the target accent, not the animated --acc
        const probe = document.createElement('div');
        document.body.append(probe);
        const v = (name) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
        const out = [];
        for (const a of ['corail', 'vert-eau', 'violet', 'bleu', 'ambre']) {
          document.documentElement.dataset.accent = a;
          out.push({ a, ink: cr(v('--acc-ink'), v('--bg')), inkGlass: cr(v('--acc-ink'), v('--glass-solid')), fill1: cr(v('--on-acc'), v('--acc-fill')), fill2: cr(v('--on-acc'), v('--acc-fill2')), acc: v('--acc') });
        }
        probe.remove();
        return out;
      });
      const accs = new Set(res.map((r) => r.acc));
      assert.equal(accs.size, 5, 'each accent changes --acc');
      for (const r of res) for (const k of ['ink', 'inkGlass', 'fill1', 'fill2']) assert.ok(r[k] >= 4.5, `${theme} ${r.a} ${k} ${r[k].toFixed(2)}`);
    } finally { await p.close(); }
  }
});

test('reduced motion (prefs): no running animations after render', async () => {
  const docs = { ...DOCS, 'settings/prefs': { weekly_goal: 3, accent: 'corail', reduced_motion: true } };
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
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
        // the open palette, with results, over the last screen
        await go(p, 'accueil');
        await p.page.keyboard.press('Control+K');
        await p.page.locator('#palette').waitFor();
        await p.page.locator('#pal-input').fill('a');
        await p.page.waitForFunction(() => document.querySelectorAll('#pal-list [role=option]').length > 3);
        const r = await p.page.evaluate(overflowScan);
        assert.ok(r.sw <= r.W, `palette: scrollWidth ${r.sw} > ${r.W}`);
        assert.deepEqual(r.bad, [], 'palette: elements past the right edge');
        const box = await p.page.locator('#palette .pal-panel').boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0, `palette panel inside the viewport: ${JSON.stringify(box)}`);
        await p.page.screenshot({ path: join(SHOTS, `palette-${width}-${theme ?? 'auto'}.png`) });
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
    // the magnifier (phone search button), then the open palette: field, close button and every result row
    await go(p, 'accueil');
    const glass = await p.page.locator('#search-btn').boundingBox();
    assert.ok(glass.width >= 44 && glass.height >= 44, `search button ${glass.width}x${glass.height}`);
    await p.page.locator('#search-btn').click();
    await p.page.locator('#palette').waitFor();
    await p.page.locator('#pal-input').fill('a');
    await p.page.waitForFunction(() => document.querySelectorAll('#pal-list [role=option]').length > 3);
    assert.deepEqual(await p.page.evaluate(tooSmall, '#palette'), [], 'palette');
    const rows = await p.page.locator('#pal-list [role=option]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    assert.ok(rows.every((h) => h >= 44), `result rows ${rows}`);
    await p.page.keyboard.press('Escape');
  } finally { await p.close(); }
});

// The home shows only the calendar's failure (one quiet line with its reason, no link); a mail failure is Suivi's to tell.
for (const [label, mcp, count] of [
  ['one reason for both sections (error)', { mode: 'error', code: 'needs_reauth' }, 1],
  ['two different reasons', { mode: 'error', code: 'needs_reauth', byTool: { outlook_calendar_search: { code: 'approval_required' } } }, 1],
  ['calendar only, mail working', { byTool: { outlook_calendar_search: { mode: 'error', code: 'upstream_error' } } }, 1],
  ['mail only, calendar working', { byTool: { outlook_email_search: { mode: 'error', code: 'upstream_error' } } }, 0],
  ['connector absent (quiet line)', { mode: 'null' }, 1],
]) {
  test(`home Outlook failure line at 430px: no overflow, no small control — ${label}`, async () => {
    const p = await open({ device: { width: 430, height: 900 }, reducedMotion: true, mcp });
    try {
      await go(p, 'accueil');
      if (count) await p.page.waitForFunction((n) => document.querySelectorAll('.home [data-outlook-note]').length === n, count);
      else await p.page.waitForFunction(() => document.querySelector('#interviews'));
      assert.equal(await p.page.locator('.home [data-outlook-note]').count(), count);
      assert.equal(await p.page.locator('.home [data-outlook-note] a').count(), 0);
      assert.deepEqual(await p.page.evaluate(tooSmall, body('accueil')), []);
      const r = await p.page.evaluate(overflowScan);
      assert.deepEqual(r.bad, []);
    } finally { await p.close(); }
  });
}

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

// ---- Task 6: Accueil « À envoyer » (ready dossiers), « À confirmer » (status proposals), follow-up texts to copy ----
const P_COBALT = 'p-0a1b2c3d4e5f6071';
const P_ECHO = 'p-1b2c3d4e5f607182';
const P_BOREALIS = 'p-2c3d4e5f60718293';
const P_DELTA = 'p-3d4e5f6071829304';
const P_HOSTILE = 'p-4e5f607182930415';
const proposal = (id, ref, company, from_status, to_status, evidence = {}) => ({
  id, ref, company, from_status, to_status,
  evidence: { from: 'rh@exemple.test', date: '2026-11-25T09:30:00Z', subject: 'Votre candidature', excerpt: 'Merci pour votre candidature.', ...evidence },
});
// Adds a proposals part (the shape export writes) to the fixture snapshot.
function withProposals(items, docs = structuredClone(DOCS)) {
  const meta = docs['snapshot/meta'];
  docs['snapshot/proposals-g1-0'] = { generation: meta.generation, items };
  meta.parts = [...meta.parts, 'snapshot/proposals-g1-0'];
  return docs;
}
const patchApp = (docs, num, patch) => {
  for (const [k, v] of Object.entries(docs)) if (k.startsWith('snapshot/apps-')) for (const a of v.items) if (a.num === num) Object.assign(a, patch);
  return docs;
};
const BOREALIS_TEXT = 'Bonjour,\n\nJe me permets de revenir vers vous au sujet de ma candidature au poste de Data Lead.\n\nBien cordialement,\nCamille Test';

test('Accueil « À envoyer »: validated dossiers by validation date, « lettre à compléter », the row opens the application', async () => {
  const docs = structuredClone(DOCS);
  // Cobalt (3) validated before Acme (1); Foxtrot (6) is « à vérifier »; Echo Systems (5) is ready but already sent; Delta (4) is ready but not validated
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-18T07:50:00Z', letter_state: 'prete', has_why: true, validated_at: '2026-11-24T09:00:00Z' } });
  patchApp(docs, 1, { dossier: { ...dossierOf(1), validated_at: '2026-11-26T09:00:00Z' } });
  patchApp(docs, 5, { dossier: { ...dossierOf(1), prepared_at: '2026-11-10T07:50:00Z', validated_at: '2026-11-20T09:00:00Z' } });
  patchApp(docs, 4, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-09T07:50:00Z' } });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    const sec = p.page.locator('#to-send');
    assert.equal((await sec.locator('h3').innerText()).trim(), 'À envoyer');
    const rows = sec.locator('[data-send]');
    assert.deepEqual(await rows.evaluateAll((l) => l.map((r) => r.dataset.send)), ['3', '1']);
    assert.match(await rows.nth(0).innerText(), /Cobalt SAS/);
    assert.doesNotMatch(await rows.nth(0).innerText(), /lettre à compléter/);
    assert.match(await rows.nth(1).innerText(), /Acme/);
    assert.match(await rows.nth(1).innerText(), /lettre à compléter/);
    assert.deepEqual(await p.page.locator('#to-review [data-review]').evaluateAll((l) => l.map((r) => r.dataset.review)), ['4'], 'the non-validated one is to read');
    await rows.nth(1).locator('[data-open]').click();
    const dlg = p.page.locator('.dlg[role=dialog][aria-modal=true]');
    await dlg.waitFor();
    assert.match(await p.page.locator('.dlg-title').innerText(), /Acme/);
    assert.equal(await dlg.locator('.cv-space').count(), 1);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil « À confirmer »: proposals with evidence; Confirmer asks for the status then marks it handled, Ignorer only marks it', async () => {
  const docs = withProposals([
    proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview', { from: 'rh@cobalt.example', date: '2026-11-24T09:00:00Z', subject: 'Invitation à un entretien', excerpt: 'Seriez-vous disponible mardi ?' }),
    proposal(P_ECHO, 5, 'Echo Systems', 'Responded', 'Rejected', { from: 'talent@echo.example', subject: 'Votre candidature', excerpt: 'Nous ne donnerons pas suite.' }),
    proposal(P_BOREALIS, 2, 'Borealis', 'Applied', 'Responded'), // already asked (pending request below)
    proposal(P_DELTA, 4, 'Delta Labs', 'Applied', 'Interview'), // handled before the page opened
  ]);
  docs['requests/r-borealis'] = { type: 'status', ref: 2, from_status: 'Applied', to_status: 'Responded', created_at: '2026-11-27T08:00:00Z', state: 'pending' };
  docs[`handled/${P_DELTA}`] = { message_id: P_DELTA, at: '2026-11-26T10:00:00Z' };
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    const sec = p.page.locator('#to-confirm');
    assert.equal((await sec.locator('h3').innerText()).trim(), 'À confirmer');
    assert.deepEqual(await sec.locator('[data-proposal]').evaluateAll((l) => l.map((r) => r.dataset.proposal)), [P_COBALT, P_ECHO]);
    const cobalt = sec.locator(`[data-proposal="${P_COBALT}"]`);
    const t = (await cobalt.innerText()).replace(/\s+/g, ' ');
    for (const s of ['Cobalt SAS', 'Envoyée', 'Entretien', 'rh@cobalt.example', '24 nov.', 'Invitation à un entretien', 'Seriez-vous disponible mardi ?']) assert.ok(t.includes(s), s);
    assert.match(t, /Envoyée\s*→\s*Entretien/);

    const before = (await requests(p)).length;
    await cobalt.locator('[data-confirm]').click();
    await p.page.waitForFunction((id) => window.__fake.db.docs[`handled/${id}`]?.message_id === id, P_COBALT);
    const asked = (await requests(p)).filter((r) => r.ref === 3);
    assert.equal(asked.length, 1);
    assert.deepEqual([asked[0].type, asked[0].from_status, asked[0].to_status, asked[0].state], ['status', 'Applied', 'Interview', 'pending']);
    // the status request is written before the proposal is marked handled
    const sets = await p.page.evaluate(() => window.__calls.filter((c) => c.fn === 'doc.set').map((c) => c.args[0].split('/')[0]));
    assert.deepEqual(sets.slice(-2), ['requests', 'handled']);
    await p.page.waitForFunction((id) => !document.querySelector(`[data-proposal="${id}"]`), P_COBALT);

    await sec.locator(`[data-proposal="${P_ECHO}"] [data-ignore]`).click();
    await p.page.waitForFunction((id) => window.__fake.db.docs[`handled/${id}`]?.message_id === id, P_ECHO);
    await p.page.waitForFunction(() => !document.querySelector('#to-confirm'));
    assert.equal((await requests(p)).length, before + 1, 'Ignorer writes no request');
    assert.equal((await requests(p)).filter((r) => r.ref === 5).length, 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil « À confirmer »: a request that cannot be written leaves the row, says why, and marks nothing', async () => {
  const docs = withProposals([proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview')]);
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.evaluate(() => { CapData.requestStatus = () => Promise.reject(new Error('Base de données indisponible')); });
    const row = p.page.locator(`#to-confirm [data-proposal="${P_COBALT}"]`);
    await row.locator('[data-confirm]').click();
    await row.locator('.req-err').waitFor();
    assert.equal((await row.locator('.req-err').innerText()).trim(), 'Base de données indisponible');
    assert.equal(await row.locator('[data-confirm]').isEnabled(), true);
    assert.equal(await p.page.evaluate((id) => `handled/${id}` in window.__fake.db.docs, P_COBALT), false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil « À confirmer »: hostile proposal values render as text; a malformed proposal is not shown', async () => {
  const docs = withProposals([
    proposal(P_HOSTILE, 8, HOSTILE, 'SKIP', 'Applied', { from: HOSTILE, subject: HOSTILE, excerpt: HOSTILE }),
    { ...proposal('not-an-id', 3, 'Cobalt SAS', 'Applied', 'Interview') },
    { ...proposal(P_ECHO, 5, 'Echo Systems', 'Responded', 'Hacked') },
    { ...proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview'), evidence: null },
  ]);
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    assert.deepEqual(await p.page.locator('#to-confirm [data-proposal]').evaluateAll((l) => l.map((r) => r.dataset.proposal)), [P_HOSTILE]);
    assert.equal(await p.page.locator('img[src=x]').count(), 0);
    assert.match(await p.page.locator('#to-confirm').innerText(), /<img src=x onerror=alert\(1\)>/);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: a follow-up with a text shows it with « Copier »; a refused copy asks to select the text', async () => {
  const p = await open({ init: clipboardStub });
  try {
    await go(p, 'accueil');
    const row = p.page.locator('#followups [data-followup]', { hasText: 'Borealis' });
    assert.equal(await row.locator('.followup-text').evaluate((e) => e.textContent), BOREALIS_TEXT);
    assert.equal((await row.locator('.followup-copy').innerText()).trim(), 'Copier');
    // Echo Systems and Foxtrot have no text: no copy button
    assert.equal(await p.page.locator('#followups .followup-copy').count(), 1);
    await row.locator('.followup-copy').click();
    await p.page.waitForFunction(() => window.__copied.length === 1);
    assert.deepEqual(await p.page.evaluate(() => window.__copied), [BOREALIS_TEXT]);
    await toastText(p, /copié/);
    assert.equal(await row.locator('.req-err').isVisible(), false);
    await p.page.evaluate(() => { window.__clipFail = true; });
    await row.locator('.followup-copy').click();
    await row.locator('.req-err').waitFor();
    assert.equal((await row.locator('.req-err').innerText()).trim(), 'Copie impossible : sélectionnez le texte.');
    assert.equal(await p.page.evaluate(() => getSelection().toString()), BOREALIS_TEXT);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: no ready dossier and no proposal to confirm, no « À relire » / « À envoyer » / « À confirmer » section and no error', async () => {
  const docs = withProposals([proposal(P_DELTA, 4, 'Delta Labs', 'Applied', 'Interview')]);
  patchApp(docs, 1, { dossier: { ...dossierOf(1), state: 'a_refaire' } });
  docs[`handled/${P_DELTA}`] = { message_id: P_DELTA, at: '2026-11-26T10:00:00Z' };
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#interviews'));
    assert.equal(await p.page.locator('#to-review, #to-send, #to-confirm').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /À relire|À envoyer|À confirmer|erreur|impossible/i);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

for (const width of [360, 430]) {
  test(`Accueil lists at ${width}px: no horizontal overflow, every control at least 44px tall`, async () => {
    const long = 'Responsable-des-partenariats-strategiques-et-de-l-innovation-ouverte';
    const docs = withProposals([
      proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Assessment', { from: `${long}@exemple.test`, subject: long, excerpt: `${long} ${long}` }),
      proposal(P_HOSTILE, 8, HOSTILE, 'SKIP', 'Applied'),
    ]);
    patchApp(docs, 1, { company: long, role: long, dossier: { ...dossierOf(1), validated_at: '2026-11-26T09:00:00Z' } });
    patchApp(docs, 3, { company: long, role: long, status: 'Evaluated', applied_on: null, posted: { on: '2026-10-20', basis: 'publiee', days: 38 }, dossier: { ...dossierOf(1), prepared_at: '2026-11-10T07:50:00Z', letter_state: 'a_completer' } });
    const p = await open({ docs, device: { width, height: 900 }, reducedMotion: true });
    try {
      await go(p, 'accueil');
      await p.page.locator('#to-confirm').waitFor();
      await p.page.locator('#to-send').waitFor();
      await p.page.locator('#to-review').waitFor();
      await p.page.locator('#interviews').waitFor();
      const r = await p.page.evaluate(overflowScan);
      assert.ok(r.sw <= r.W, `scrollWidth ${r.sw} > ${r.W}`);
      assert.deepEqual(r.bad, []);
      assert.deepEqual(await p.page.evaluate(tooSmall, body('accueil')), []);
      await p.page.screenshot({ path: join(SHOTS, `accueil-lists-${width}.png`), fullPage: true });
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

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

// final wave F9: a dossier with a retouche asked for is not ready to send
test('Accueil « À relire »: a dossier with a pending retouche (snapshot or page request) is not listed', async () => {
  const docs = structuredClone(DOCS);
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-18T07:50:00Z', letter_state: 'prete', has_why: true, retouche_pending: true } });
  patchApp(docs, 6, { status: 'Evaluated', applied_on: null, posted: { on: '2026-11-10', basis: 'publiee', days: 17 }, dossier: { ...dossierOf(1), prepared_at: '2026-11-19T07:50:00Z', letter_state: 'prete', has_why: true } });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    const rows = p.page.locator('#to-review [data-review]');
    await p.page.locator('#to-review').waitFor();
    assert.deepEqual(await rows.evaluateAll((l) => l.map((r) => r.dataset.review)), ['6', '1'], 'Cobalt (3) has a retouche pending');
    await p.page.evaluate(() => CapData.requestRetouche(6, 'Mettre la roadmap en avant'));
    await p.page.waitForFunction(() => [...document.querySelectorAll('#to-review [data-review]')].map((r) => r.dataset.review).join() === '1');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil « À relire » / « À envoyer »: a dossier whose offer is set aside or to check is not listed', async () => {
  const docs = structuredClone(DOCS);
  const tri = (verdict, raison) => ({ verdict, raison, par_candidat: false, at: '2026-11-26T06:10:00.000Z' });
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, tri: tri('ecarte', 'Hors zone : Ville-Lointaine, 105 km'), dossier: { ...dossierOf(1), prepared_at: '2026-11-18T07:50:00Z' } });
  patchApp(docs, 6, { status: 'Evaluated', applied_on: null, tri: tri('a_verifier', 'Lieu à situer : Bourg-Exemple'), dossier: { ...dossierOf(1), prepared_at: '2026-11-19T07:50:00Z' } });
  patchApp(docs, 5, { status: 'Evaluated', applied_on: null, tri: tri('ecarte', 'Autre métier : support'), dossier: { ...dossierOf(1), prepared_at: '2026-11-10T07:50:00Z', validated_at: '2026-11-20T09:00:00Z' } });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.locator('#to-review').waitFor();
    assert.deepEqual(await p.page.locator('#to-review [data-review]').evaluateAll((l) => l.map((r) => r.dataset.review)), ['1']);
    assert.equal(await p.page.locator('#to-send').count(), 0, 'a validated dossier of a set-aside offer is not to send');
    assert.deepEqual(p.errors, []);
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

test('Accueil: validating moves a dossier from « À relire » to « À envoyer » (validated first, oldest validation first)', async () => {
  const docs = structuredClone(DOCS);
  // Cobalt (3) prepared first, not validated; Foxtrot (6) validated; Acme (1) prepared last, not validated
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-18T07:50:00Z', letter_state: 'prete', has_why: true } });
  patchApp(docs, 6, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-25T07:50:00Z', validated_at: VALIDATED_AT } });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.locator('#to-send').waitFor();
    const ids = (sel, key) => p.page.locator(sel).evaluateAll((l, k) => l.map((r) => r.dataset[k]).join(), key);
    assert.equal(await ids('#to-send [data-send]', 'send'), '6');
    assert.equal(await ids('#to-review [data-review]', 'review'), '1,3', 'oldest posting first (Acme 9 days, Cobalt 6)');
    // a valider request written here moves Acme to « À envoyer », after Foxtrot (validated earlier)
    await p.page.evaluate((prep) => CapData.requestValidate(1, prep), dossierOf(1).prepared_at);
    await p.page.waitForFunction(() => [...document.querySelectorAll('#to-send [data-send]')].map((r) => r.dataset.send).join() === '6,1');
    assert.equal(await ids('#to-review [data-review]', 'review'), '3');
    // and a devalider request on Foxtrot sends it back to « À relire »
    await p.page.evaluate(() => CapData.requestUnvalidate(6));
    await p.page.waitForFunction(() => [...document.querySelectorAll('#to-send [data-send]')].map((r) => r.dataset.send).join() === '1');
    assert.equal(await ids('#to-review [data-review]', 'review'), '6,3');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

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

test('Accueil « À envoyer »: a pending valider with a malformed created_at counts as validated, at an unknown date, after the dated ones', async () => {
  const docs = structuredClone(DOCS);
  patchApp(docs, 3, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-18T07:50:00Z' } });
  patchApp(docs, 6, { status: 'Evaluated', applied_on: null, dossier: { ...dossierOf(1), prepared_at: '2026-11-25T07:50:00Z', validated_at: VALIDATED_AT } });
  docs['requests/r-odd'] = { type: 'valider', ref: 3, prepared_at: '2026-11-18T07:50:00Z', created_at: 'pas une date', state: 'pending' };
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.locator('#to-send').waitFor();
    const view = () => p.page.locator('#to-send [data-send]').evaluateAll((l) => l.map((r) => r.dataset.send));
    assert.deepEqual(await view(), ['6', '3']);
    assert.deepEqual(await p.page.locator('#to-review [data-review]').evaluateAll((l) => l.map((r) => r.dataset.review)), ['1']);
    // the row order is stable: a later repaint (clock moved) gives the same list
    const html = await p.page.locator('#to-send').innerHTML();
    await p.page.waitForTimeout(1100);
    await p.page.evaluate(() => CapData.requestNote(5, 'Rien'));
    await p.page.waitForTimeout(150);
    assert.equal(await p.page.locator('#to-send').innerHTML(), html);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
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

test('agency offers read « ? via X » in the sheet title and the home rows; without a name « ? via un cabinet »', async () => {
  const docs = withApps({ 2: { company: '?', via: 'Cabinet Nord' } });
  const p = await openCv({ docs });
  try {
    const dlg = await openSheetRaw(p, 2);
    assert.equal((await dlg.locator('.dlg-title').innerText()).trim(), '? via Cabinet Nord');
    await p.page.keyboard.press('Escape');
    await go(p, 'accueil');
    const row = p.page.locator('#followups [data-followup]', { hasText: 'Data Lead' });
    assert.match(await row.innerText(), /Relancer\s+\? via Cabinet Nord/);
    assert.equal(await p.page.evaluate(() => CapUI.companyLabel({ company: '?', via: '  ' })), '? via un cabinet');
    assert.equal(await p.page.evaluate(() => CapUI.companyLabel({ company: '' })), 'Entreprise non précisée');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: the follow-up text to copy is plain text, like the sheet', async () => {
  const docs = structuredClone(DOCS);
  docs['snapshot/meta'].followups_due.find((f) => f.num === 2).text = '**Bonjour**,\n\n- Je reviens vers vous\n\n\n\nCordialement';
  const p = await open({ docs, init: clipboardStub });
  try {
    await go(p, 'accueil');
    const row = p.page.locator('#followups [data-followup]', { hasText: 'Borealis' });
    const plain = 'Bonjour,\n\nJe reviens vers vous\n\nCordialement';
    assert.equal(await row.locator('.followup-text').evaluate((e) => e.textContent), plain);
    await row.locator('.followup-copy').click();
    await p.page.waitForFunction(() => window.__copied.length === 1);
    assert.deepEqual(await p.page.evaluate(() => window.__copied), [plain]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- Task 10: the morning screen (« écran du matin »), the three tabs, the old links ----
const YESTERDAY_EVENING = '2026-11-26T17:05:00.000Z'; // 18:05 in Paris, the day before NOW
const NOW_ISO = new Date(NOW).toISOString();
// The fixture with a given last visit (null: no settings/visite at all) and app patches.
function morningDocs(visit, patches = {}) {
  const docs = structuredClone(DOCS);
  if (visit === null) delete docs['settings/visite']; else docs['settings/visite'] = { at: visit };
  for (const [num, patch] of Object.entries(patches)) patchApp(docs, Number(num), patch);
  return docs;
}
const garde = (at) => ({ verdict: 'garde', raison: null, par_candidat: false, at });
const matin = (p) => p.page.locator('#matin');
async function waitMatin(p) {
  await matin(p).waitFor();
  await p.page.waitForFunction(() => document.querySelector('#matin')?.dataset.view === 'matin');
}

test('morning screen: a visit yesterday and one new kept offer → the screen, its title, the offer with « Nouvelle »; the tab content is hidden', async () => {
  const docs = morningDocs(YESTERDAY_EVENING, { 1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') } });
  const p = await open({ docs, hash: 'accueil' });
  try {
    await waitMatin(p);
    assert.match(await p.page.locator('#h-matin').innerText(), /^Bonjour/);
    assert.match(await p.page.locator('#matin .m-since').innerText(), /^Depuis ta visite d'hier, 18 h 05/);
    const offers = p.page.locator('#matin [data-m-offer]');
    assert.equal(await offers.count(), 1);
    assert.match(await offers.first().innerText(), /Acme/);
    assert.match(await offers.first().innerText(), /Nouvelle/);
    assert.equal(await p.page.locator('#screen-accueil').isVisible(), false);
    assert.equal(await p.page.locator('#nav [data-route="accueil"]').getAttribute('aria-current'), 'page');
    assert.ok(await p.page.locator('#matin button', { hasText: 'Voir mon tableau de bord' }).isVisible());
    assert.ok(await p.page.locator('#matin button', { hasText: 'Revoir' }).isVisible());
    // opening the screen records nothing: a page closed now shows it again next time
    assert.equal(await p.page.evaluate(() => window.__fake.db.docs['settings/visite'].at), YESTERDAY_EVENING);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: a new Evaluated offer with no tri yet counts as a new offer; a non-Evaluated one does not', async () => {
  const docs = morningDocs(YESTERDAY_EVENING, {
    1: { status: 'Evaluated', first_seen_at: '2026-11-27T06:10:00.000Z', tri: null },
    3: { status: 'Applied', first_seen_at: '2026-11-27T06:11:00.000Z', tri: null },
  });
  const p = await open({ docs, hash: 'accueil' });
  try {
    await waitMatin(p);
    assert.deepEqual(await p.page.locator('#matin [data-m-offer]').evaluateAll((l) => l.map((e) => e.dataset.mOffer)), ['1']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: the visit time is written like Accueil, « 8 h 05 » (no leading zero)', async () => {
  const docs = morningDocs('2026-11-26T07:05:00.000Z', { 1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') } });
  const p = await open({ docs, hash: 'accueil' });
  try {
    await waitMatin(p);
    assert.match(await p.page.locator('#matin .m-since').innerText(), /^Depuis ta visite d'hier, 8 h 05$/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: a visit already today → Accueil opens directly', async () => {
  const docs = morningDocs('2026-11-27T06:30:00.000Z', { 1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') } });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.waitForTimeout(150);
    assert.equal(await matin(p).isVisible(), false);
    assert.ok(await p.page.locator('#screen-accueil').isVisible());
    assert.equal(await p.page.evaluate(() => CapMatin.shouldShow(CapApp.state(), Date.now())), false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: nothing new since yesterday\'s visit → Accueil opens directly', async () => {
  const p = await open({ docs: morningDocs('2026-11-26T20:00:00.000Z'), mcp: { mode: 'null' } });
  try {
    await go(p, 'accueil');
    await p.page.waitForTimeout(150);
    assert.equal(await matin(p).isVisible(), false);
    // hidden because nothing is new, not because the data was missing
    assert.equal(await p.page.evaluate(() => CapApp.state().visit_loaded && CapApp.state().status), 'ok');
    assert.equal(await p.page.evaluate(() => CapMatin.shouldShow(CapApp.state(), Date.now())), false);
  } finally { await p.close(); }
});

test('morning screen without any recorded visit: only the last 24 hours (30 old offers, 1 new → one listed)', async () => {
  const docs = morningDocs(null);
  const part = Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'));
  const acme = docs[part].items.find((a) => a.num === 1);
  for (let i = 0; i < 30; i++) {
    docs[part].items.push({ ...structuredClone(acme), num: 100 + i, company: `Ancienne ${i}`, score: 4.9, dossier: null, first_seen_at: '2026-11-20T06:00:00.000Z', tri: garde('2026-11-20T06:05:00.000Z') });
  }
  docs[part].items.push({ ...structuredClone(acme), num: 200, company: 'Récente SAS', score: 3.1, dossier: null, first_seen_at: '2026-11-27T05:00:00.000Z', tri: garde('2026-11-27T05:05:00.000Z') });
  const p = await open({ docs, mcp: { mode: 'null' } });
  try {
    await waitMatin(p);
    const offers = p.page.locator('#matin [data-m-offer]');
    assert.equal(await offers.count(), 1);
    assert.match(await offers.first().innerText(), /Récente SAS/);
    assert.doesNotMatch(await matin(p).innerText(), /Ancienne|et \d+ autres/);
    assert.match(await p.page.locator('#matin .m-since').innerText(), /24 dernières heures/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: « Voir mon tableau de bord » writes settings/visite and shows Accueil; « Revoir » writes nothing', async () => {
  const docs = morningDocs(YESTERDAY_EVENING, { 1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') } });
  const p = await open({ docs });
  try {
    await waitMatin(p);
    await p.page.locator('#matin button', { hasText: 'Revoir' }).click();
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.evaluate(() => window.__fake.db.docs['settings/visite'].at), YESTERDAY_EVENING);
    assert.ok(await matin(p).isVisible());
    await p.page.locator('#matin button', { hasText: 'Voir mon tableau de bord' }).click();
    await p.page.waitForFunction((at) => window.__fake.db.docs['settings/visite']?.at === at, NOW_ISO);
    await p.page.locator('#screen-accueil').waitFor();
    assert.equal(await matin(p).isVisible(), false);
    assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), 'accueil');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: Escape and a tab both leave it and record the visit (never a trap)', async () => {
  const docs = morningDocs(YESTERDAY_EVENING, { 1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') } });
  const p = await open({ docs });
  try {
    await waitMatin(p);
    await p.page.keyboard.press('Escape');
    await p.page.waitForFunction((at) => window.__fake.db.docs['settings/visite']?.at === at, NOW_ISO);
    assert.equal(await matin(p).isVisible(), false);
    assert.ok(await p.page.locator('#screen-accueil').isVisible());
  } finally { await p.close(); }
  const q = await open({ docs });
  try {
    await waitMatin(q);
    await q.page.locator('#nav [data-route="offres"]').click();
    await q.page.waitForFunction((at) => window.__fake.db.docs['settings/visite']?.at === at, NOW_ISO);
    await q.page.locator('#screen-offres').waitFor();
    assert.equal(await matin(q).isVisible(), false);
    assert.equal(await q.page.evaluate(() => location.hash), '#offres');
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('morning screen under reduced motion: shown at once, no CSS animation running, even after « Revoir »', async () => {
  const docs = morningDocs(YESTERDAY_EVENING, { 1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') } });
  const p = await open({ docs, reducedMotion: false });
  try {
    await p.page.emulateMedia({ reducedMotion: 'reduce' });
    await waitMatin(p);
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
    await p.page.locator('#matin button', { hasText: 'Revoir' }).click();
    await p.page.waitForTimeout(50);
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
    assert.ok(await p.page.locator('#matin [data-m-offer]').first().isVisible());
  } finally { await p.close(); }
  const q = await open({ docs, reducedMotion: true });
  try {
    await waitMatin(q);
    assert.equal(await q.page.evaluate(() => document.getAnimations().length), 0);
  } finally { await q.close(); }
});

test('morning screen with motion: offers rise one by one (90 ms apart), set-aside ones slide left; nothing left running afterwards', async () => {
  const docs = morningDocs(YESTERDAY_EVENING, {
    1: { first_seen_at: '2026-11-27T06:10:00.000Z', tri: garde('2026-11-27T06:12:00.000Z') },
  });
  const part = Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'));
  const acme = docs[part].items.find((a) => a.num === 1);
  docs[part].items.push({ ...structuredClone(acme), num: 300, company: 'Seconde SARL', score: 3.6, dossier: null, first_seen_at: '2026-11-27T06:20:00.000Z', tri: garde('2026-11-27T06:21:00.000Z') });
  docs[part].items.push({ ...structuredClone(acme), num: 301, company: 'Lointaine SA', score: 3.0, dossier: null, first_seen_at: '2026-11-27T06:20:00.000Z', tri: { verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km', par_candidat: false, at: '2026-11-27T06:21:00.000Z' } });
  const p = await open({ docs, reducedMotion: false, mcp: { mode: 'null' } });
  try {
    await waitMatin(p);
    const anims = await p.page.evaluate(() => document.getAnimations().map((a) => ({ name: a.animationName, delay: a.effect.getTiming().delay, el: a.effect.target.closest('[data-m-offer], [data-m-out]')?.dataset ? Object.keys(a.effect.target.closest('[data-m-offer], [data-m-out]').dataset)[0] : null })));
    const offers = anims.filter((a) => a.el === 'mOffer').map((a) => a.delay).sort((a, b) => a - b);
    assert.equal(offers.length, 2);
    assert.equal(offers[1] - offers[0], 90);
    assert.ok(anims.some((a) => a.el === 'mOut'), 'the set-aside offer slides');
    assert.match(await p.page.locator('#matin [data-m-out]').innerText(), /Lointaine SA[\s\S]*Hors zone : Ville-Lointaine, 105 km/);
    await p.page.waitForFunction(() => document.getAnimations().length === 0, null, { timeout: 5000 });
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: groups in order, none empty, hostile values as text, « et n autres » past 8 offers', async () => {
  const docs = morningDocs(YESTERDAY_EVENING);
  const part = Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'));
  const acme = docs[part].items.find((a) => a.num === 1);
  for (let i = 0; i < 10; i++) {
    docs[part].items.push({ ...structuredClone(acme), num: 400 + i, company: i === 0 ? '<img src=x onerror=alert(1)>' : `Neuve ${i}`, score: 3 + i / 10, dossier: null, first_seen_at: '2026-11-27T06:00:00.000Z', tri: garde('2026-11-27T06:01:00.000Z') });
  }
  docs[part].items.push({ ...structuredClone(acme), num: 500, company: 'Douteuse', dossier: null, first_seen_at: '2026-11-27T06:00:00.000Z', tri: { verdict: 'a_verifier', raison: 'Lieu à situer : Bourg-<b>Exemple</b>', par_candidat: false, at: '2026-11-27T06:01:00.000Z' } });
  const p = await open({ docs, mcp: { mode: 'null' } });
  try {
    await waitMatin(p);
    assert.deepEqual(await p.page.locator('#matin .m-group h2').allInnerTexts(), ['Nouvelles offres, par note', 'À vérifier']);
    // every group in the DOM has items; no title without its list
    assert.deepEqual(await p.page.evaluate(() => [...document.querySelectorAll('#matin .m-group')].map((g) => g.querySelectorAll('li').length > 0)), [true, true]);
    assert.equal(await p.page.locator('#matin [data-m-offer]').count(), 8);
    assert.match(await p.page.locator('#matin .m-more').innerText(), /^et 2 autres$/);
    // sorted by score: 4.0 (Neuve 9) first
    assert.match(await p.page.locator('#matin [data-m-offer]').first().innerText(), /Neuve 9/);
    assert.match(await p.page.locator('#matin [data-m-check]').innerText(), /Lieu à situer : Bourg-<b>Exemple<\/b>/);
    assert.equal(await p.page.locator('#matin img, #matin b').count(), 0);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen: replies (a new status proposal) and set-aside offers of the triage after the visit', async () => {
  const docs = withProposals([proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview', { date: '2026-11-27T07:15:00Z', subject: 'Invitation à un entretien' })], morningDocs('2026-11-26T05:00:00.000Z'));
  const p = await open({ docs, mcp: { mode: 'null' } });
  try {
    await waitMatin(p);
    const titles = await p.page.locator('#matin .m-group h2').allInnerTexts();
    assert.deepEqual(titles, ['Réponses reçues', 'Écartées']);
    assert.match(await p.page.locator('#matin [data-m-reply]').innerText(), /Cobalt SAS[\s\S]*Invitation à un entretien/);
    // the triage line of 2026-11-26T06:31Z is after the visit; Kilo (2026-11-25) is not
    const out = await p.page.locator('#matin [data-m-out]').allInnerTexts();
    assert.equal(out.length, 1);
    assert.match(out[0], /careers\.hotel-exemple\.test[\s\S]*Hors zone : Ville-Lointaine, 105 km/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('tabs: Accueil, Offres, Suivi; #messages leads to Suivi, #candidatures to Offres; Suivi hidden while nothing is sent, and #suivi then shows Accueil', async () => {
  const p = await open();
  try {
    await go(p, 'accueil');
    assert.deepEqual(await p.page.evaluate(() => CapApp.ROUTES), ['accueil', 'offres', 'suivi']);
    assert.deepEqual((await p.page.locator('#nav .nav-item:visible').allInnerTexts()).map((s) => s.trim()), ['Accueil', 'Offres', 'Suivi']);
    for (const [hash, want] of [['messages', 'suivi'], ['candidatures', 'offres'], ['suivi', 'suivi'], ['nimportequoi', 'accueil']]) {
      await p.page.evaluate((h) => { location.hash = h; }, hash);
      await p.page.waitForFunction((n) => !document.getElementById(`screen-${n}`).hidden, want);
      assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), want, `#${hash}`);
      assert.deepEqual(await p.page.evaluate(() => [...document.querySelectorAll('[data-screen]')].filter((e) => !e.hidden).map((e) => e.dataset.screen)), [want]);
      if (hash === 'messages') { // the old Messages link shows Suivi's cards (Messages is gone)
        await p.page.waitForFunction(() => document.querySelectorAll('#screen-suivi .sv-card').length > 0);
        assert.equal(await p.page.locator('#screen-suivi .bubble, #screen-suivi [data-group]').count(), 0);
      }
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const docs = structuredClone(DOCS);
  for (const n of [2, 3, 4, 5, 6, 7]) patchApp(docs, n, { status: 'Evaluated', applied_on: null });
  const q = await open({ docs });
  try {
    await go(q, 'accueil');
    assert.deepEqual((await q.page.locator('#nav .nav-item:visible').allInnerTexts()).map((s) => s.trim()), ['Accueil', 'Offres']);
    await q.page.evaluate(() => { location.hash = 'suivi'; });
    await q.page.waitForFunction(() => location.hash === '#accueil' && !document.getElementById('screen-accueil').hidden);
    assert.equal(await q.page.evaluate(() => document.getElementById('screen-suivi').hidden), true);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('style: system font, no Google Fonts, light grey page and white cards', async () => {
  const p = await open();
  try {
    await go(p, 'accueil');
    assert.equal(await p.page.locator('link[href*="fonts.googleapis"], link[href*="fonts.gstatic"]').count(), 0);
    const st = await p.page.evaluate(() => ({ font: getComputedStyle(document.body).fontFamily, bg: getComputedStyle(document.body).backgroundColor, h1: getComputedStyle(document.querySelector('#h-accueil')).fontSize, w: getComputedStyle(document.querySelector('#h-accueil')).fontWeight }));
    assert.match(st.font, /^-apple-system/);
    assert.doesNotMatch(st.font, /Manrope|Fraunces/);
    assert.equal(st.bg, 'rgb(242, 242, 247)');
    assert.equal(st.h1, '34px');
    assert.equal(st.w, '800');
  } finally { await p.close(); }
});

// ---- Task 10, fix round 1 ----
test('morning screen: set-aside offers stop at 8 with « et n autres »; at rest they are dimmed and slid left, the reason AA', async () => {
  const docs = morningDocs(YESTERDAY_EVENING);
  const part = Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'));
  const acme = docs[part].items.find((a) => a.num === 1);
  for (let i = 0; i < 11; i++) {
    docs[part].items.push({ ...structuredClone(acme), num: 600 + i, company: `Lointaine ${i}`, dossier: null, first_seen_at: '2026-11-27T06:00:00.000Z', tri: { verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km', par_candidat: false, at: '2026-11-27T06:01:00.000Z' } });
  }
  const p = await open({ docs, mcp: { mode: 'null' }, reducedMotion: true });
  try {
    await waitMatin(p);
    assert.deepEqual(await p.page.locator('#matin .m-group h2').allInnerTexts(), ['Écartées']);
    assert.equal(await p.page.locator('#matin [data-m-out]').count(), 8);
    assert.match(await p.page.locator('#matin .m-ecartees .m-more').innerText(), /^et 3 autres$/);
    // reduced motion: the final, dimmed state at once, with no opacity on the text
    const rest = await p.page.evaluate(() => {
      const li = document.querySelector('#matin [data-m-out]');
      const why = li.querySelector('.m-why');
      const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = getComputedStyle(document.body).backgroundColor; cv.fillRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255); };
      const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const x = lum(getComputedStyle(why).color), y = lum(getComputedStyle(li).backgroundColor);
      return { transform: getComputedStyle(li).transform, opacity: getComputedStyle(li).opacity, whyOpacity: getComputedStyle(why).opacity, cr: (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) };
    });
    assert.notEqual(rest.transform, 'none');
    assert.equal(rest.opacity, '1');
    assert.equal(rest.whyOpacity, '1');
    assert.ok(rest.cr >= 4.5, `reason contrast ${rest.cr.toFixed(2)}`);
    assert.equal(await p.page.evaluate(() => document.getAnimations().length), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('morning screen with motion: a set-aside offer ends dimmed and slid left, like its resting state', async () => {
  const docs = morningDocs(YESTERDAY_EVENING);
  const part = Object.keys(docs).find((k) => k.startsWith('snapshot/apps-'));
  const acme = docs[part].items.find((a) => a.num === 1);
  docs[part].items.push({ ...structuredClone(acme), num: 700, company: 'Lointaine SA', dossier: null, first_seen_at: '2026-11-27T06:00:00.000Z', tri: { verdict: 'ecarte', raison: 'Hors zone', par_candidat: false, at: '2026-11-27T06:01:00.000Z' } });
  const p = await open({ docs, mcp: { mode: 'null' }, reducedMotion: false });
  try {
    await waitMatin(p);
    const frames = await p.page.evaluate(() => {
      const a = document.getAnimations().find((x) => x.animationName === 'm-away');
      return a ? a.effect.getKeyframes().map((k) => ({ opacity: k.opacity, transform: k.transform })) : null;
    });
    assert.ok(frames, 'm-away runs');
    assert.equal(frames[0].opacity, '0');
    assert.match(frames.at(-1).transform, /translateX\(-8px\) scale\(0?\.97\)/);
    await p.page.waitForFunction(() => document.getAnimations().length === 0, null, { timeout: 5000 });
    assert.notEqual(await p.page.evaluate(() => getComputedStyle(document.querySelector('#matin [data-m-out]')).transform), 'none');
  } finally { await p.close(); }
});

test('morning screen: when a live update empties every group, Accueil is shown and the visit is not recorded', async () => {
  const docs = withProposals([proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview', { date: '2026-11-27T07:15:00Z', subject: 'Invitation à un entretien' })], morningDocs(YESTERDAY_EVENING));
  const p = await open({ docs, mcp: { mode: 'null' } });
  try {
    await waitMatin(p);
    assert.equal(await p.page.locator('#matin [data-m-reply]').count(), 1);
    // the proposal is handled elsewhere (another device): the only group empties
    await p.page.evaluate((id) => CapData.markHandled(id), P_COBALT);
    await p.page.locator('#screen-accueil').waitFor();
    assert.equal(await matin(p).isVisible(), false);
    assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), 'accueil');
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.evaluate(() => window.__fake.db.docs['settings/visite'].at), YESTERDAY_EVENING);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---- Suivi: one card per sent application, the most recent sending first ----
const SV = '#screen-suivi .screen-body';
const svCard = (p, num) => p.page.locator(`${SV} .sv-card[data-num="${num}"]`);
const svNums = (p) => p.page.locator(`${SV} .sv-card:not([hidden])`).evaluateAll((l) => l.map((c) => Number(c.dataset.num)));
const svText = (loc) => loc.innerText().then((t) => t.replace(/\s+/g, ' ').trim());
const svChips = (p) => p.page.locator(`${SV} [data-filter]`).evaluateAll((l) => l.map((b) => [b.dataset.filter, b.innerText.replace(/\s+/g, ' ').trim(), b.getAttribute('aria-pressed')]));
// Acme (1) sent on 20 Nov.: its e-mails (acme.fr) and its event (« Point avec Acme ») land on its card
const sentAcme = (docs = structuredClone(DOCS)) => patchApp(docs, 1, { status: 'Applied', applied_on: '2026-11-20' });
const acmeMail = (id, at, subject, extra = {}) => ({ id, subject, sender: 'rh@acme.fr', senderName: 'Service RH', receivedDateTime: at, summary: 'Bonjour.', webLink: `https://outlook.office365.com/owa/?ItemID=${id}`, ...extra });
const ACME_MAILS = [
  acmeMail('acme-a', '2026-11-24T08:00:00Z', 'Accusé de réception'),
  acmeMail('acme-c', '2026-11-26T09:12:00Z', 'Invitation à un échange'),
  acmeMail('acme-b', '2026-11-25T15:00:00Z', 'Votre candidature', { senderName: '', sender: 'talent@acme.fr' }),
  { moreResults: false },
];

test('Suivi: one card per sent application (Speculative to Rejected, Hired too), the most recent sending first; company, role, status, « envoyée le … · il y a n jours »', async () => {
  const docs = sentAcme();
  addApps(docs, [
    { num: 10, status: 'Speculative', company: 'Juliet Exemple', applied_on: '2026-11-26' },
    { num: 12, status: 'Hired', company: 'Kilo Exemple', applied_on: '2026-09-01' },
    { num: 13, status: 'Discarded', company: 'Lima Exemple', applied_on: '2026-11-01' },
    { num: 14, status: 'Offer', company: 'Mike Exemple', applied_on: null },
  ]);
  const p = await open({ docs });
  try {
    await go(p, 'suivi');
    // by applied_on, newest first; a row without a date after the dated ones; Evaluated (none here), SKIP (8) and Discarded (13) out
    assert.deepEqual(await svNums(p), [10, 4, 3, 6, 1, 2, 5, 7, 12, 14]);
    const cobalt = await svText(svCard(p, 3));
    for (const s of ['Cobalt SAS', 'Engineering Manager', 'Envoyée', 'envoyée le 24 nov. · il y a 3 jours']) assert.ok(cobalt.includes(s), s);
    assert.match(await svText(svCard(p, 10)), /Spontanée.*envoyée le 26 nov\. · il y a 1 jour/);
    assert.match(await svText(svCard(p, 7)), /Refusée/);
    assert.doesNotMatch(await svText(svCard(p, 14)), /envoyée le/); // no date, no line
    assert.equal(await p.page.locator(`${SV} button`, { hasText: 'Marquer comme traité' }).count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi « Dernières nouvelles »: the 2 latest e-mails of the company, newest first, sender, subject, date and an Outlook link', async () => {
  const p = await open({ docs: sentAcme(), mcp: { emails: ACME_MAILS } });
  try {
    await go(p, 'suivi');
    const card = svCard(p, 1);
    await card.locator('.sv-mail').first().waitFor();
    assert.equal(await card.locator('.sv-news .sv-h').innerText(), 'Dernières nouvelles');
    const mails = await card.locator('.sv-mail').evaluateAll((l) => l.map((m) => m.innerText.replace(/\s+/g, ' ').trim()));
    assert.equal(mails.length, 2);
    assert.match(mails[0], /Service RH.*26 nov\. à 10:12.*Invitation à un échange/);
    assert.match(mails[1], /talent@acme\.fr.*25 nov\. à 16:00.*Votre candidature/);
    assert.deepEqual(await card.locator('.sv-mail a').evaluateAll((l) => l.map((a) => [a.getAttribute('href'), a.target, a.rel])), [
      ['https://outlook.office365.com/owa/?ItemID=acme-c', '_blank', 'noopener noreferrer'],
      ['https://outlook.office365.com/owa/?ItemID=acme-b', '_blank', 'noopener noreferrer'],
    ]);
    // another company's card has no e-mail line, and no empty « Dernières nouvelles »
    assert.equal(await svCard(p, 3).locator('.sv-news').count(), 0);
    assert.equal(await p.page.locator(`${SV} [data-handle], ${SV} .bubble`).count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi « Prochaine relance »: a due follow-up shows its date, its text with « Copier » and « J\'ai relancé »; a double click writes one relance request', async () => {
  const p = await open({ init: clipboardStub });
  try {
    await go(p, 'suivi');
    const bor = svCard(p, 2);
    assert.match(await svText(bor.locator('.sv-follow')), /Prochaine relance 17 nov\. · en retard/);
    assert.equal(await bor.locator('.followup-text').evaluate((e) => e.textContent), BOREALIS_TEXT);
    await bor.locator('[data-copy]').click();
    await p.page.waitForFunction(() => window.__copied.length === 1);
    assert.deepEqual(await p.page.evaluate(() => window.__copied), [BOREALIS_TEXT]);
    // Echo Systems is due without a text: the button, no copy; Cobalt is not due yet: its date only
    assert.equal(await svCard(p, 5).locator('[data-relance]').count(), 1);
    assert.equal(await svCard(p, 5).locator('[data-copy]').count(), 0);
    assert.match(await svText(svCard(p, 3).locator('.sv-follow')), /Prochaine relance 1 déc\. · à venir/);
    assert.equal(await svCard(p, 3).locator('[data-relance], [data-copy]').count(), 0);
    // Gamma Corp (Rejected) has no follow-up line at all
    assert.equal(await svCard(p, 7).locator('.sv-follow').count(), 0);
    await bor.locator('[data-relance]').dblclick();
    await p.page.waitForFunction(() => /Relance enregistrée/.test(document.querySelector('#screen-suivi .sv-card[data-num="2"] .sv-follow')?.textContent || ''));
    await p.page.waitForTimeout(150);
    const asked = (await requests(p)).filter((r) => r.type === 'relance');
    assert.deepEqual(asked.map((r) => [r.ref, r.state]), [[2, 'pending']]);
    assert.equal(await svCard(p, 2).locator('[data-relance]').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi « J\'ai relancé »: a request that cannot be written enables the button again and says why', async () => {
  const p = await open();
  try {
    await go(p, 'suivi');
    await p.page.evaluate(() => { CapData.requestRelance = () => Promise.reject(new Error('Base de données indisponible')); });
    const bor = svCard(p, 2);
    await bor.locator('[data-relance]').click();
    await bor.locator('.sv-follow .req-err').waitFor();
    assert.equal((await bor.locator('.sv-follow .req-err').innerText()).trim(), 'Base de données indisponible');
    assert.equal(await bor.locator('[data-relance]').isEnabled(), true);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi filters: En attente, Entretien, Refus with their counts, each hidden when empty; a filter shows only its cards', async () => {
  const p = await open();
  try {
    await go(p, 'suivi');
    // fixture: Applied 2, 3, 4 and Responded 5 wait; Interview 6; Rejected 7
    assert.deepEqual(await svChips(p), [['tout', 'Toutes 6', 'true'], ['attente', 'En attente 4', 'false'], ['entretien', 'Entretien 1', 'false'], ['refus', 'Refus 1', 'false']]);
    await p.page.locator(`${SV} [data-filter=refus]`).click();
    assert.deepEqual(await svNums(p), [7]);
    assert.equal(await p.page.locator(`${SV} [data-filter=refus]`).getAttribute('aria-pressed'), 'true');
    await p.page.locator(`${SV} [data-filter=attente]`).click();
    assert.deepEqual(await svNums(p), [4, 3, 2, 5]);
    await p.page.locator(`${SV} [data-filter=tout]`).click();
    assert.equal((await svNums(p)).length, 6);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // no Rejected row: no Refus filter; nothing but waiting rows: no filter at all (it would show the same list)
  const q = await open({ docs: patchApp(structuredClone(DOCS), 7, { status: 'Applied' }) });
  try {
    await go(q, 'suivi');
    assert.deepEqual((await svChips(q)).map((c) => c[0]), ['tout', 'attente', 'entretien']);
  } finally { await q.close(); }
  const docs = structuredClone(DOCS);
  for (const n of [6, 7]) patchApp(docs, n, { status: 'Applied' });
  const r = await open({ docs });
  try {
    await go(r, 'suivi');
    assert.equal(await r.page.locator(`${SV} [data-filter]`).count(), 0);
    assert.equal((await svNums(r)).length, 6);
  } finally { await r.close(); }
});

test('Suivi filters from Accueil: the Refus figure opens Suivi on Refus; Envoyées and Réponses on every card; the request is read once', async () => {
  const p = await open();
  try {
    await go(p, 'accueil');
    await p.page.locator('#figures [data-fig=refus]').click();
    await p.page.waitForFunction(() => location.hash === '#suivi' && document.querySelector('#screen-suivi .sv-card'));
    await p.page.waitForFunction(() => document.querySelector('#screen-suivi [data-filter=refus]')?.getAttribute('aria-pressed') === 'true');
    assert.deepEqual(await svNums(p), [7]);
    assert.equal(await p.page.evaluate(() => 'suiviFilter' in CapUI.intent), false);
    for (const fig of ['reponses', 'envoyees']) {
      await go(p, 'accueil');
      await p.page.locator(`#figures [data-fig=${fig}]`).click();
      await p.page.waitForFunction(() => location.hash === '#suivi' && !('suiviFilter' in CapUI.intent)); // read once by Suivi's render
      assert.equal(await p.page.locator(`${SV} [data-filter=tout]`).getAttribute('aria-pressed'), 'true', fig);
      assert.equal((await svNums(p)).length, 6, fig);
    }
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi with Outlook failing: the cards show, without « Dernières nouvelles » and without an error inside a card; the page says why once', async () => {
  for (const [mcp, outlook, reason] of [
    [{ mode: 'error', code: 'needs_reauth' }, 'error', /Reconnectez Microsoft 365/],
    [{ mode: 'null' }, 'unavailable', /Outlook n'est pas accessible depuis cet appareil/],
  ]) {
    const p = await open({ docs: sentAcme(), mcp: { ...mcp, emails: ACME_MAILS } });
    try {
      await p.page.evaluate(() => { location.hash = 'suivi'; });
      await p.page.waitForFunction((o) => document.querySelector('#screen-suivi .screen-body')?.dataset.outlook === o, outlook);
      await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal((await svNums(p)).length, 7);
      assert.equal(await p.page.locator(`${SV} .sv-news, ${SV} .sv-mail`).count(), 0);
      for (const t of await p.page.locator(`${SV} .sv-card`).allInnerTexts()) assert.doesNotMatch(t, /Outlook|Reconnectez|accessible/);
      assert.equal(await p.page.locator(`${SV} [data-outlook-note]`).count(), 1);
      assert.match(await p.page.locator(`${SV} [data-outlook-note]`).innerText(), reason);
      assert.equal(await svCard(p, 1).locator('.sv-int').count(), 0); // the calendar fails too: no interview line
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('Suivi: the recruiter (the dossier\'s contact) and the next interview from Outlook; each line absent when empty', async () => {
  const p = await open({ docs: sentAcme() });
  try {
    await go(p, 'suivi');
    await svCard(p, 6).locator('.sv-int').waitFor();
    assert.equal(await svText(svCard(p, 1).locator('.sv-rec')), 'Recruteur Alex Exemple · Talent Acquisition');
    assert.equal(await svText(svCard(p, 6).locator('.sv-int')), 'Entretien lundi 30 novembre · 14:00');
    assert.equal(await svText(svCard(p, 1).locator('.sv-int')), 'Entretien vendredi 27 novembre · 16:30'); // 15:30 UTC, shown in Paris time
    // the contact links follow the sheet's LinkedIn rule: the card shows text only
    assert.equal(await svCard(p, 1).locator('.sv-rec a').count(), 0);
    assert.equal(await svCard(p, 3).locator('.sv-rec, .sv-int').count(), 0);
    // order inside a card: head, recruiter, news, follow-up, interview
    const order = await svCard(p, 1).evaluate((c) => [...c.querySelectorAll('.sv-head, .sv-rec, .sv-news, .sv-follow, .sv-int')].map((e) => ['sv-head', 'sv-rec', 'sv-news', 'sv-follow', 'sv-int'].find((k) => e.classList.contains(k))));
    assert.deepEqual(order, ['sv-head', 'sv-rec', 'sv-news', 'sv-int']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi: a pending status proposal sits in its card; Confirmer writes the status then handled, and it leaves the card and Accueil; Ignorer only marks it', async () => {
  const docs = withProposals([
    proposal(P_COBALT, 3, 'Cobalt SAS', 'Applied', 'Interview', { from: 'rh@cobalt.example', date: '2026-11-24T09:00:00Z', subject: 'Invitation à un entretien', excerpt: 'Seriez-vous disponible mardi ?' }),
    proposal(P_ECHO, 5, 'Echo Systems', 'Responded', 'Rejected'),
  ]);
  const p = await open({ docs, mcp: { emails: [{ moreResults: false }] } });
  try {
    await go(p, 'suivi');
    const cobalt = svCard(p, 3);
    const t = await svText(cobalt.locator('.sv-news'));
    for (const s of ['Dernières nouvelles', 'Envoyée', 'Entretien', 'rh@cobalt.example', 'Invitation à un entretien', 'Seriez-vous disponible mardi ?']) assert.ok(t.includes(s), s);
    assert.equal(await cobalt.locator(`[data-proposal="${P_COBALT}"] [data-confirm]`).count(), 1);
    await cobalt.locator('[data-confirm]').click();
    await p.page.waitForFunction((id) => window.__fake.db.docs[`handled/${id}`]?.message_id === id, P_COBALT);
    const asked = (await requests(p)).filter((r) => r.ref === 3);
    assert.deepEqual(asked.map((r) => [r.type, r.from_status, r.to_status]), [['status', 'Applied', 'Interview']]);
    await p.page.waitForFunction((id) => !document.querySelector(`#screen-suivi [data-proposal="${id}"]`), P_COBALT);
    assert.equal(await svCard(p, 3).locator('.sv-news').count(), 0); // nothing else to tell: the block goes
    await svCard(p, 5).locator('[data-ignore]').click();
    await p.page.waitForFunction((id) => window.__fake.db.docs[`handled/${id}`]?.message_id === id, P_ECHO);
    assert.equal((await requests(p)).filter((r) => r.ref === 5).length, 0);
    await go(p, 'accueil');
    assert.equal(await p.page.locator('#to-confirm').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi: a tap on a card (or its head) opens the sheet; the e-mail link and the card\'s buttons do not', async () => {
  const p = await open({ docs: sentAcme(), init: clipboardStub });
  try {
    await go(p, 'suivi');
    await svCard(p, 3).locator('.sv-sent').click();
    await p.page.locator('#app-detail').waitFor();
    assert.match(await p.page.locator('.dlg-title').innerText(), /Cobalt SAS/);
    assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), 'suivi');
    await p.page.keyboard.press('Escape');
    await p.page.locator('#app-detail').waitFor({ state: 'detached' });
    await svCard(p, 2).locator('.sv-head').focus();
    await p.page.keyboard.press('Enter');
    await p.page.locator('#app-detail').waitFor();
    assert.match(await p.page.locator('.dlg-title').innerText(), /Borealis/);
    await p.page.keyboard.press('Escape');
    await p.page.locator('#app-detail').waitFor({ state: 'detached' });
    await svCard(p, 2).locator('[data-copy]').click();
    await svCard(p, 1).locator('.sv-mail a').first().evaluate((a) => a.addEventListener('click', (e) => e.preventDefault()));
    await svCard(p, 1).locator('.sv-mail a').first().click();
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.locator('#app-detail').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi: hostile e-mail, contact and event values render as text; a javascript: or http: link is never a link', async () => {
  const emails = [
    acmeMail('h-1', '2026-11-26T09:12:00Z', `${HOSTILE} candidature`, { senderName: HOSTILE, webLink: 'javascript:alert(5)' }),
    acmeMail('h-2" data-x="1', '2026-11-26T08:00:00Z', 'Entretien', { webLink: 'http://outlook.office365.com/owa/?ItemID=h-2' }),
    { moreResults: false },
  ];
  const events = [{ id: 'e-h', subject: `Entretien Acme ${HOSTILE}`, start: { dateTime: '2026-11-30T11:00:00', timeZone: HOSTILE }, end: null, location: { displayName: HOSTILE }, webLink: 'javascript:alert(9)' }];
  const docs = sentAcme();
  patchApp(docs, 1, { dossier: { ...dossierOf(1), contact: { name: HOSTILE, title: HOSTILE, profile_url: 'javascript:alert(1)' } } });
  const p = await open({ docs, mcp: { emails, events } });
  try {
    await go(p, 'suivi');
    const card = svCard(p, 1);
    await card.locator('.sv-mail').nth(1).waitFor();
    assert.equal(await p.page.locator(`${SV} img, ${SV} script, ${SV} [data-x]`).count(), 0);
    assert.equal(await card.locator('a').count(), 0);
    const t = await card.innerText();
    assert.ok(t.split(HOSTILE).length >= 5, t);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Suivi with nothing sent: the tab is hidden and the palette does not offer Suivi', async () => {
  const docs = structuredClone(DOCS);
  for (const n of [2, 3, 4, 5, 6, 7]) patchApp(docs, n, { status: 'Evaluated', applied_on: null });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    assert.equal(await p.page.locator('#nav [data-route=suivi]').isVisible(), false);
    await p.page.keyboard.press('Control+K');
    await p.page.locator('#palette').waitFor();
    const opts = () => p.page.locator('#pal-list [role=option]').evaluateAll((l) => l.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    assert.deepEqual((await opts()).map((t) => t.replace(/ Page$/, '')), ['Accueil', 'Offres']);
    await p.page.locator('#pal-input').fill('suivi');
    assert.equal((await opts()).filter((o) => /^Suivi/.test(o)).length, 0);
    await p.page.keyboard.press('Escape');
    // one sent (a pending « J'ai envoyé » counts): the tab and the palette entry come back
    await p.page.evaluate(() => CapData.requestStatus(3, 'Applied'));
    await p.page.waitForFunction(() => !document.querySelector('#nav [data-route=suivi]').closest('li').hidden);
    await p.page.keyboard.press('Control+K');
    await p.page.locator('#palette').waitFor();
    assert.deepEqual((await opts()).map((t) => t.replace(/ Page$/, '')), ['Accueil', 'Offres', 'Suivi']);
    await p.page.keyboard.press('Escape');
    await go(p, 'suivi');
    assert.deepEqual(await svNums(p), [3]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('#suivi with nothing sent shows Accueil and the address becomes #accueil (no history entry, no hashchange); with one sent it stays', async () => {
  const docs = structuredClone(DOCS);
  for (const n of [2, 3, 4, 5, 6, 7]) patchApp(docs, n, { status: 'Evaluated', applied_on: null });
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.evaluate(() => { window.__hc = 0; addEventListener('hashchange', () => { window.__hc++; }); });
    for (const hash of ['suivi', 'messages']) {
      const before = await p.page.evaluate(() => history.length);
      await p.page.evaluate((h) => { location.hash = h; }, hash);
      await p.page.waitForFunction(() => location.hash === '#accueil');
      await p.page.waitForTimeout(50);
      assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), 'accueil', hash);
      assert.equal(await p.page.locator('#screen-accueil').isVisible(), true, hash);
      assert.equal(await p.page.locator('#screen-suivi').isVisible(), false, hash);
      assert.equal(await p.page.evaluate(() => history.length), before + 1, hash); // the typed entry only: the redirect adds none
    }
    assert.equal(await p.page.evaluate(() => window.__hc), 2); // one per typed hash: the redirect fires none
    // CapApp.show('suivi') lands on Accueil too
    await p.page.evaluate(() => CapApp.show('suivi'));
    await p.page.waitForFunction(() => location.hash === '#accueil');
    assert.equal(await p.page.locator('#screen-suivi').isVisible(), false);
    // once an application is sent, #suivi works again
    await p.page.evaluate(() => CapData.requestStatus(3, 'Applied'));
    await p.page.waitForFunction(() => !document.querySelector('#nav [data-route=suivi]').closest('li').hidden);
    await go(p, 'suivi');
    assert.equal(await p.page.evaluate(() => location.hash), '#suivi');
    assert.deepEqual(await svNums(p), [3]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // a deep link to #suivi with nothing sent opens on Accueil; one sent application keeps it on Suivi
  for (const [d, hash, screen] of [[docs, '#accueil', 'accueil'], [sentAcme(structuredClone(docs)), '#suivi', 'suivi']]) {
    const q = await open({ docs: d, hash: 'suivi' });
    try {
      await q.page.waitForFunction((s) => document.querySelector(`#screen-${s} .screen-body`)?.dataset.view === s && !document.querySelector(`#screen-${s}`).hidden, screen);
      await q.page.waitForTimeout(100);
      assert.equal(await q.page.evaluate(() => location.hash), hash);
      assert.equal(await q.page.locator(`#screen-${screen}`).isVisible(), true, screen);
      assert.equal(await q.page.locator(`#screen-${screen === 'suivi' ? 'accueil' : 'suivi'}`).isVisible(), false, screen);
      assert.deepEqual(q.errors, []);
    } finally { await q.close(); }
  }
});

test('#suivi while the data is still loading: no redirect until the data says nothing is sent', async () => {
  const docs = structuredClone(DOCS);
  for (const n of [2, 3, 4, 5, 6, 7]) patchApp(docs, n, { status: 'Evaluated', applied_on: null });
  const p = await open({ docs, hash: 'suivi', manualStart: true });
  try {
    await p.page.waitForTimeout(100);
    assert.equal(await p.page.evaluate(() => location.hash), '#suivi');
    assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), 'suivi');
    await p.page.evaluate(() => CapApp.connect());
    await p.page.waitForFunction(() => location.hash === '#accueil');
    assert.equal(await p.page.evaluate(() => CapApp.currentRoute()), 'accueil');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});
