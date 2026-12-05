// Live, read-only Outlook (the e-mails and the next interview on the Suivi cards, the interviews on Accueil) against the
// fake `mcp`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, EMAILS, EVENTS, NOW } from './fixtures.mjs';

const SERVER = 'Microsoft 365';
const TOOLS = ['outlook_email_search', 'outlook_calendar_search'];

let server, browser, DOCS;
// Acme (1) is sent here, so its e-mails (acme.fr) and its event land on its Suivi card.
const sentAcme = (docs) => {
  for (const [k, v] of Object.entries(docs)) if (k.startsWith('snapshot/apps-')) for (const a of v.items) if (a.num === 1) Object.assign(a, { status: 'Applied', applied_on: '2026-11-20' });
  return docs;
};
before(async () => { DOCS = sentAcme(fixtureDocs()); server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

async function open(opts = {}) {
  const { docs = DOCS, mcp = {}, ...rest } = opts;
  const fake = { db: { docs: structuredClone(docs) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS, ...mcp } };
  const p = await openPage(browser, { url: server.url, now: NOW, reducedMotion: true, fake, ...rest });
  p.page.setDefaultTimeout(5000);
  p.dialogs = [];
  p.page.on('dialog', (d) => { p.dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  return p;
}
const body = (name) => `#screen-${name} .screen-body`;
// Waits for the screen to be rendered and, on Suivi, for its mail section to reach `outlook` (ok | error | unavailable).
async function go(p, name, outlook = 'ok') {
  await p.page.evaluate((n) => { location.hash = n; }, name);
  await p.page.waitForFunction(([sel, n, o]) => {
    const el = document.querySelector(sel);
    return el?.dataset.view === n && (o === null || el.dataset.outlook === o);
  }, [body(name), name, name === 'suivi' ? outlook : null]);
  await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 60)));
const acme = (p) => p.page.locator(`${body('suivi')} .sv-card[data-num="1"]`);
// the subjects of the e-mails on Acme's card
const acmeMails = (p) => acme(p).locator('.sv-subj').allInnerTexts().then((a) => a.map((s) => s.trim()));
const note = (p) => p.page.locator(`${body('suivi')} [data-outlook-note]`);
const mcpCalls = (p) => p.page.evaluate(() => window.__calls.filter((c) => c.ns === 'mcp'));
const setMcp = (p, patch) => p.page.evaluate((x) => { Object.assign(window.__fake.mcp, x); window.__mcpRefetch(); }, patch);

for (const shape of ['array', 'blocks']) {
  test(`Suivi (${shape} payload): Acme's card shows its e-mail with its Outlook link; promo, unmatched and trailer dropped`, async () => {
    const p = await open({ mcp: { shape } });
    try {
      await go(p, 'suivi');
      assert.deepEqual(await acmeMails(p), ['Suite à notre échange']);
      const txt = await p.page.locator(body('suivi')).innerText();
      assert.match(await acme(p).locator('.sv-mail').innerText(), /Service RH/);
      assert.doesNotMatch(txt, /Black Friday|Votre candidature/); // a job e-mail of no company sits on no card
      assert.equal(await p.page.locator(`${body('suivi')} .sv-mail`).count(), 1);
      assert.equal(await acme(p).locator('.sv-mail a').getAttribute('href'), 'https://outlook.office365.com/owa/?ItemID=AAMk-acme-1');
      assert.equal(await p.page.locator(`${body('suivi')} button`, { hasText: 'Marquer comme traité' }).count(), 0);
      assert.equal(await note(p).count(), 0);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('hostile subject, sender and links render as text, a hostile zone is never printed: no element, no link, no dialog', async () => {
  const emails = [
    { id: 'x-1', subject: '<script>alert(1)</script> candidature', sender: '"><img src=x onerror=alert(2)>@acme.fr', senderName: '<img src=x onerror=alert(3)>', receivedDateTime: '2026-11-26T09:12:00Z', summary: '<b onmouseover=alert(4)>entretien</b>', webLink: 'javascript:alert(5)' },
    { id: 'x-3" data-x="1', subject: 'Recrutement', sender: 'rh@acme.fr', senderName: 'RH', receivedDateTime: '2026-11-26T10:00:00Z', summary: 'ok', webLink: 'https://outlook.office365.com/owa/?a="><img src=x>' },
    { id: 'x-2', subject: 'Entretien', sender: 'rh@acme.fr', senderName: 'RH', receivedDateTime: 'pas une date', summary: '', webLink: 'http://outlook.office365.com/owa/?ItemID=x-2' },
  ];
  const events = [
    { id: 'e-1', subject: 'Entretien Acme <script>alert(6)</script>', start: { dateTime: '2026-11-27T11:00:00', timeZone: '<img src=x onerror=alert(7)>' }, end: null, location: { displayName: '<img src=x onerror=alert(8)>' }, webLink: 'javascript:alert(9)' },
    { id: 'e-2', subject: 'Interview', start: 'n\'importe quoi', location: 42 },
  ];
  const p = await open({ mcp: { emails, events } });
  try {
    await go(p, 'suivi');
    const m = acme(p);
    await m.locator('.sv-int').waitFor();
    // the two latest (an undated one comes last, so x-2 is not shown)
    assert.deepEqual(await acmeMails(p), ['Recrutement', '<script>alert(1)</script> candidature']);
    assert.ok(await m.locator('text=<img src=x onerror=alert(3)>').first().isVisible());
    // an unreadable zone is read as Paris time, and no zone is printed
    assert.equal((await m.locator('.sv-int').innerText()).replace(/\s+/g, ' ').trim(), 'Entretien vendredi 27 novembre · 11:00');
    assert.equal(await p.page.locator(`${body('suivi')} script, ${body('suivi')} img, ${body('suivi')} b`).count(), 0);
    assert.equal(await p.page.locator('a[href^="javascript"], a[href^="http:"]').count(), 0);
    assert.equal(await m.locator('.sv-mail', { hasText: 'candidature' }).locator('a').count(), 0);
    assert.equal(await m.locator('.sv-mail', { hasText: 'Recrutement' }).locator('a[href^="https://outlook.office365.com/"]').count(), 1);
    assert.equal(await p.page.locator('[data-x]').count(), 0);
    await go(p, 'accueil');
    assert.equal(await p.page.locator(`${body('accueil')} script, ${body('accueil')} img`).count(), 0);
    await p.page.waitForTimeout(100);
    assert.deepEqual(p.dialogs, []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  // an http: link is not linked either
  const q = await open({ mcp: { emails: [emails[2]] } });
  try {
    await go(q, 'suivi');
    assert.deepEqual(await acmeMails(q), ['Entretien']);
    assert.equal(await acme(q).locator('a').count(), 0);
  } finally { await q.close(); }
});

test('mcp unavailable (null): Suivi says so once, above the cards; Accueil and follow-ups still render', async () => {
  const p = await open({ mcp: { mode: 'null' } });
  try {
    await go(p, 'suivi', 'unavailable');
    assert.match(await note(p).innerText(), /Outlook n'est pas accessible depuis cet appareil/);
    assert.equal(await p.page.locator(`${body('suivi')} [data-authorize]`).count(), 0);
    assert.equal(await acme(p).count(), 1);
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('.home') && document.querySelector('[data-outlook-note=calendar]'));
    assert.match(await p.page.locator(body('accueil')).innerText(), /Outlook n'est pas accessible depuis cet appareil/);
    assert.match(await p.page.locator('#followups').innerText(), /Borealis/); // follow-ups still render
    assert.deepEqual(await mcpCalls(p), []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

const COPY = {
  needs_reauth: /Reconnectez Microsoft 365 dans claude\.ai → Réglages → Connecteurs\./,
  server_not_connected: /Ajoutez le connecteur Microsoft 365 dans claude\.ai → Réglages → Connecteurs\./,
  selection_required: /Ajoutez le connecteur Microsoft 365 dans claude\.ai → Réglages → Connecteurs\./,
  not_in_manifest: /L'accès à Outlook n'est pas autorisé pour cette page\./,
  blocked_by_policy: /L'accès à Outlook n'est pas autorisé pour cette page\./,
  not_granted: /Outlook n'est pas accessible depuis cet appareil\./,
  server_unavailable: /Outlook ne répond pas pour l'instant\./,
  forbidden: /Outlook ne répond pas pour l'instant\./, // unknown code: treated as upstream_error
};
test('error from the first delivery: one French line per error code above the cards, no e-mail, no button', async () => {
  for (const [code, copy] of Object.entries(COPY)) {
    const p = await open({ mcp: { mode: 'error', code } });
    try {
      const status = code === 'not_granted' ? 'unavailable' : 'error';
      await go(p, 'suivi', status);
      assert.equal(await note(p).count(), 1, `${code}: one line for Outlook`);
      assert.match(await note(p).innerText(), copy, code);
      assert.equal(await p.page.locator(`${body('suivi')} .sv-mail, ${body('suivi')} .sv-news, ${body('suivi')} [data-authorize]`).count(), 0, code);
      for (const t of await p.page.locator(`${body('suivi')} .sv-card`).allInnerTexts()) assert.doesNotMatch(t, copy, `${code}: never inside a card`);
      assert.equal((await mcpCalls(p)).filter((c) => c.fn !== 'watchTool').length, 0, `${code}: no retry, no call`);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('authorization error after a good delivery retracts the data on every screen', async () => {
  const p = await open();
  try {
    await go(p, 'suivi');
    assert.equal(await p.page.locator(`${body('suivi')} .sv-mail`).count(), 1);
    await setMcp(p, { mode: 'error', code: 'needs_reauth' });
    await go(p, 'suivi', 'error');
    assert.match(await note(p).innerText(), COPY.needs_reauth);
    assert.equal(await p.page.locator(`${body('suivi')} .sv-mail, ${body('suivi')} .sv-int`).count(), 0);
    assert.doesNotMatch(await p.page.locator(body('suivi')).innerText(), /Suite à notre échange/);
    await go(p, 'accueil');
    const home = await p.page.locator(body('accueil')).innerText();
    assert.doesNotMatch(home, /Point avec Acme|Entretiens à venir/);
    assert.match(home, COPY.needs_reauth);
    assert.equal((await mcpCalls(p)).filter((c) => c.fn !== 'watchTool').length, 0, 'never retried');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an authorization error on one watch retracts the whole section: nothing stale comes back', async () => {
  const second = { ...EMAILS[0], id: 'AAMk-acme-2', subject: 'Point d\'étape', receivedDateTime: '2026-11-25T09:00:00Z', webLink: 'https://outlook.office365.com/owa/?ItemID=AAMk-acme-2' };
  const p = await open({ mcp: { storedAt: 1e20, emails: [...EMAILS, second] } }); // an absurd cache stamp must not break the page
  try {
    await go(p, 'suivi');
    assert.deepEqual(await acmeMails(p), ['Suite à notre échange', 'Point d\'étape']);
    const one = (tool, input) => input.query === 'candidature';
    await p.page.evaluate((src) => { Object.assign(window.__fake.mcp, { mode: 'error', code: 'needs_reauth' }); window.__mcpRefetch(new Function(`return ${src}`)()); }, one.toString());
    await go(p, 'suivi', 'error');
    assert.equal(await p.page.locator(`${body('suivi')} .sv-mail`).count(), 0);
    // that watch recovers without the first e-mail: what the other watches held before the denial stays retracted
    await p.page.evaluate((src) => {
      Object.assign(window.__fake.mcp, { mode: 'ok', emails: window.__fake.mcp.emails.filter((m) => m.id !== 'AAMk-acme-1') });
      window.__mcpRefetch(new Function(`return ${src}`)());
    }, one.toString());
    await go(p, 'suivi');
    assert.deepEqual(await acmeMails(p), ['Point d\'étape']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// The home shows the calendar only (« Entretiens à venir »): a calendar failure is told in one quiet line with its reason;
// a mail failure is Suivi's to tell, and the home keeps showing the interviews.
const notes = (p) => p.page.locator('.home [data-outlook-note]');
test('Accueil: mail needs approval while the calendar works: interviews kept, nothing about mail on the home', async () => {
  const p = await open({ mcp: { byTool: { outlook_email_search: { mode: 'error', code: 'approval_required' } } } });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelector('#interviews'));
    assert.equal(await notes(p).count(), 0);
    assert.match(await p.page.locator('#interviews').innerText(), /Point avec Acme/);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /Autoris|messages? à traiter/);
    await go(p, 'suivi', 'error'); // the button lives on the Suivi screen, above the cards
    assert.equal(await note(p).locator('button', { hasText: 'Autoriser Outlook' }).count(), 1);
    assert.match(await acme(p).locator('.sv-int').innerText(), /27 novembre/); // the calendar still feeds the card
    assert.equal((await mcpCalls(p)).filter((c) => c.fn === 'callTool').length, 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: calendar needs a reconnection while mail works: the calendar reason is shown, no interviews, no link', async () => {
  const p = await open({ mcp: { byTool: { outlook_calendar_search: { mode: 'error', code: 'needs_reauth' } } } });
  try {
    await go(p, 'suivi');
    assert.equal(await acme(p).locator('.sv-int').count(), 0);
    await go(p, 'accueil');
    await notes(p).first().waitFor();
    assert.equal(await notes(p).count(), 1);
    assert.match(await p.page.locator('.home [data-outlook-note="calendar"]').innerText(), COPY.needs_reauth);
    assert.equal(await p.page.locator('.home [data-outlook-note="calendar"] a').count(), 0);
    assert.equal(await p.page.locator('#interviews').count(), 0);
    assert.doesNotMatch(await p.page.locator(body('accueil')).innerText(), /Point avec Acme/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('Accueil: both sections failing give one calendar line, with the calendar\'s own reason', async () => {
  const same = await open({ mcp: { mode: 'error', code: 'needs_reauth' } });
  try {
    await go(same, 'suivi', 'error');
    await go(same, 'accueil');
    await notes(same).first().waitFor();
    assert.equal(await notes(same).count(), 1);
    assert.match(await same.page.locator('.home [data-outlook-note]').innerText(), COPY.needs_reauth);
    assert.equal((await same.page.locator(body('accueil')).innerText()).match(/Reconnectez/g).length, 1);
  } finally { await same.close(); }
  const two = await open({ mcp: { mode: 'error', code: 'needs_reauth', byTool: { outlook_calendar_search: { code: 'server_unavailable' } } } });
  try {
    await go(two, 'suivi', 'error');
    await go(two, 'accueil');
    await notes(two).first().waitFor();
    assert.equal(await notes(two).count(), 1);
    assert.match(await two.page.locator('.home [data-outlook-note="calendar"]').innerText(), COPY.server_unavailable);
    assert.doesNotMatch(await two.page.locator(body('accueil')).innerText(), /Reconnectez/);
    assert.deepEqual(two.errors, []);
  } finally { await two.close(); }
});

test('transient error after a good delivery keeps the data with « peut-être pas à jour »', async () => {
  const p = await open({ mcp: { storedAt: Date.parse('2026-11-27T08:30:00Z') } });
  try {
    await go(p, 'suivi');
    assert.equal(await note(p).count(), 0);
    await setMcp(p, { mode: 'error', code: 'server_unavailable', retryable: true });
    await p.page.waitForFunction((sel) => /peut-être pas à jour/.test(document.querySelector(sel)?.textContent || ''), body('suivi'));
    assert.match(await note(p).innerText(), /E-mails Outlook : peut-être pas à jour/);
    assert.deepEqual(await acmeMails(p), ['Suite à notre échange']); // the data is kept
    for (const t of await p.page.locator(`${body('suivi')} .sv-card`).allInnerTexts()) assert.doesNotMatch(t, /peut-être pas à jour/);
    await go(p, 'accueil');
    assert.match(await p.page.locator('#interviews').innerText(), /Point avec Acme/); // the data is kept
    assert.match(await p.page.locator('.home .todo-quiet').first().innerText(), /Outlook : peut-être pas à jour/);
    // back to normal on the next good delivery
    await setMcp(p, { mode: 'ok' });
    await go(p, 'suivi');
    await p.page.waitForFunction((sel) => !/peut-être pas à jour/.test(document.querySelector(sel)?.textContent || ''), body('suivi'));
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('approval_required: « Autoriser Outlook » calls callTool once on click and renders its result', async () => {
  const p = await open({ mcp: { mode: 'error', code: 'approval_required' } });
  try {
    await go(p, 'suivi', 'error');
    const m = p.page.locator(body('suivi'));
    assert.match(await note(p).innerText(), /Autorisez l'accès à Outlook pour afficher vos messages\./);
    assert.equal(await m.locator('.sv-mail').count(), 0);
    const btn = note(p).locator('button', { hasText: 'Autoriser Outlook' });
    assert.equal(await btn.count(), 1);
    await settle(p);
    assert.equal((await mcpCalls(p)).filter((c) => c.fn === 'callTool').length, 0, 'a watch never asks for approval');
    const watched = (await mcpCalls(p)).filter((c) => c.fn === 'watchTool' && c.args[1] === 'outlook_email_search').map((c) => JSON.stringify(c.args.slice(0, 3)));
    // slow refetch: the watches stay silent after the click, so only the callTool result can fill the screen
    await p.page.evaluate(() => { window.__fake.mcp.latencyMs = 600000; });
    await btn.click();
    await go(p, 'suivi');
    assert.deepEqual(await acmeMails(p), ['Suite à notre échange']);
    const calls = (await mcpCalls(p)).filter((c) => c.fn === 'callTool');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args[0], SERVER);
    assert.equal(calls[0].args[1], 'outlook_email_search');
    assert.ok(watched.includes(JSON.stringify(calls[0].args.slice(0, 3))), 'the same call as one of the watches');
    assert.equal(await m.locator('button', { hasText: 'Autoriser Outlook' }).count(), 0);
    const inv = (await mcpCalls(p)).filter((c) => c.fn === 'invalidate');
    assert.deepEqual(inv.map((c) => c.args.slice(0, 2)), [[SERVER, 'outlook_email_search']]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('approval refused: the button stays, one call per click, nothing rendered', async () => {
  const p = await open({ mcp: { mode: 'error', code: 'approval_required', deny: true } });
  try {
    await go(p, 'suivi', 'error');
    const pl = p.page.locator(body('suivi'));
    const btn = pl.locator('button', { hasText: 'Autoriser Outlook' });
    await btn.click();
    await p.page.waitForFunction(() => window.__calls.some((c) => c.fn === 'callTool'));
    await settle(p);
    const calls = (await mcpCalls(p)).filter((c) => c.fn === 'callTool');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args[1], 'outlook_email_search');
    assert.equal(await btn.count(), 1);
    assert.equal(await btn.isEnabled(), true);
    assert.equal(await pl.locator('.sv-mail').count(), 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// « Marquer comme traité » left with Messages: the handled/ store is still read (CapOutlook's handled flag, the morning
// screen), never written from Suivi; Accueil has no « à traiter » count any more.
test('handled messages: a message handled before the page opened reads as handled; Suivi shows e-mails whatever their state and writes nothing', async () => {
  const docs = { ...DOCS, 'handled/AAMk-acme-1': { message_id: 'AAMk-acme-1', at: '2026-11-26T10:00:00Z' } };
  const p = await open({ docs });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => CapOutlook.getState().messages.length === 2);
    assert.deepEqual(await p.page.evaluate(() => CapOutlook.getState().messages.map((m) => [m.id, m.handled])), [['AAMk-acme-1', true], ['AAMk-inconnu-1', false]]);
    assert.equal(await p.page.locator('#to-handle, [data-count=messages]').count(), 0);
    await go(p, 'suivi');
    assert.deepEqual(await acmeMails(p), ['Suite à notre échange']);
    await acme(p).locator('.sv-head').click(); // opens the sheet: nothing is marked
    await p.page.locator('#app-detail').waitFor();
    assert.deepEqual(Object.keys(await p.page.evaluate(() => window.__fake.db.docs)).filter((k) => k.startsWith('handled/')), ['handled/AAMk-acme-1']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('only the two read tools are watched, once per identity, with the documented inputs', async () => {
  const p = await open();
  try {
    for (const s of ['accueil', 'suivi', 'offres', 'suivi']) await go(p, s);
    await settle(p);
    const calls = await mcpCalls(p);
    assert.ok(calls.length > 0);
    for (const c of calls) {
      assert.equal(c.fn, 'watchTool', 'display only: no callTool, no other API');
      assert.equal(c.args[0], SERVER);
      assert.ok(TOOLS.includes(c.args[1]), c.args[1]);
      assert.deepEqual(c.args[3], { refetchInterval: 300000 });
    }
    const ids = calls.map((c) => JSON.stringify(c.args.slice(0, 3)));
    assert.equal(new Set(ids).size, ids.length, 'one watch per identity');
    const mail = calls.filter((c) => c.args[1] === 'outlook_email_search').map((c) => c.args[2]);
    assert.deepEqual(mail.filter((i) => i.query).map((i) => i.query), ['candidature', 'entretien', 'recrutement', 'interview', 'recruiter']);
    assert.deepEqual(mail.filter((i) => i.sender).map((i) => i.sender), ['acme.fr']);
    for (const i of mail) {
      assert.equal(i.limit, 25);
      assert.equal(i.afterDateTime, '2026-10-28T00:00:00.000Z'); // 30 days before, on a day boundary (cache-stable)
      assert.equal('folderName' in i, false);
      assert.ok(!(i.query && i.sender));
    }
    const cal = calls.filter((c) => c.args[1] === 'outlook_calendar_search').map((c) => c.args[2]);
    // Monday 00:00 of this week in Paris, to the end of the 14th day after today (Paris): stable all day long
    assert.deepEqual(cal, [{ query: '*', afterDateTime: '2026-11-22T23:00:00.000Z', beforeDateTime: '2026-12-11T23:00:00.000Z', order: 'oldest', limit: 25 }]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('a later snapshot with a new company domain adds one watch and re-registers none', async () => {
  const p = await open();
  try {
    await go(p, 'suivi');
    const before = (await mcpCalls(p)).length;
    await p.page.evaluate(async () => {
      const db = await claude.use('db');
      const docs = structuredClone(window.__fake.db.docs);
      const meta = docs['snapshot/meta'];
      meta.generation = 'g-next';
      meta.companies.find((c) => c.name === 'Borealis').domains = ['borealis.test'];
      for (const part of meta.parts) await db.doc(part).set({ ...docs[part], generation: 'g-next' });
      await db.doc('snapshot/meta').set(meta);
    });
    await p.page.waitForFunction((n) => window.__calls.filter((c) => c.ns === 'mcp').length > n, before);
    await settle(p);
    const added = (await mcpCalls(p)).slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0].fn, 'watchTool');
    // an Applied company is asked before an Evaluated one, but existing watches are left alone
    assert.deepEqual(added[0].args[2], { sender: 'borealis.test', afterDateTime: '2026-10-28T00:00:00.000Z', limit: 25 });
    await go(p, 'suivi'); // still ok: no bad_request from a duplicate registration
    assert.deepEqual(await acmeMails(p), ['Suite à notre échange']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('empty database: #suivi shows Accueil\'s French empty state (nothing sent) and Outlook is not started', async () => {
  const p = await openPage(browser, { url: server.url, now: NOW, fake: { db: { docs: {} }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS } } });
  try {
    await p.page.evaluate(() => { location.hash = 'suivi'; });
    await p.page.waitForFunction((sel) => document.querySelector(sel)?.dataset.view === 'gate-empty' && location.hash === '#accueil', body('accueil'));
    assert.match(await p.page.locator(`${body('accueil')} .empty`).innerText(), /synchronisation/);
    assert.equal(await p.page.locator('#screen-suivi').isVisible(), false);
    assert.deepEqual(await mcpCalls(p), []);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('no message and no event: the cards show without « Dernières nouvelles » or an interview, and no empty text', async () => {
  const p = await open({ mcp: { emails: [{ moreResults: false }], events: [] } });
  try {
    await go(p, 'suivi');
    assert.equal(await acme(p).count(), 1);
    assert.equal(await p.page.locator(`${body('suivi')} .sv-news, ${body('suivi')} .sv-int, ${body('suivi')} .empty, ${body('suivi')} [data-outlook-note]`).count(), 0);
    assert.doesNotMatch(await p.page.locator(body('suivi')).innerText(), /Aucun message|Rien à afficher/);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('itemsOf: array, wrapped array and text blocks give the same items; trailers and junk are dropped', async () => {
  const p = await open();
  try {
    const r = await p.page.evaluate(() => {
      const a = { id: 'a', subject: 'A' }, b = { id: 'b', subject: 'B' }, trailer = { moreResults: true, nextOffset: 25 };
      const ids = (res) => CapOutlook.itemsOf(res).map((o) => o.id);
      const text = (v) => ({ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) });
      return {
        payload: ids({ content: [], payload: [a, b, trailer] }),
        structured: ids({ structuredContent: [a, b], payload: 'ignored' }),
        wrapped: ids({ payload: { value: [a, b, trailer], total: 2 } }),
        wrappedKeys: ['items', 'results', 'messages', 'events'].map((k) => ids({ structuredContent: { [k]: [a] } }).join()),
        blocks: ids({ content: [text(a), text(b), text(trailer)], payload: a }),
        blockArray: ids({ content: [text([a, b])], payload: 'not json' }),
        junk: ids({ content: [text('pas du JSON'), { type: 'image', data: 'x' }, text(a), text('42'), null], payload: 'pas du JSON' }),
        mixed: ids({ payload: [a, null, 'x', 3, [b], trailer] }),
        none: [ids(null), ids({}), ids({ payload: 'texte' }), ids('x')],
      };
    });
    assert.deepEqual(r, {
      payload: ['a', 'b'], structured: ['a', 'b'], wrapped: ['a', 'b'], wrappedKeys: ['a', 'a', 'a', 'a'],
      blocks: ['a', 'b'], blockArray: ['a', 'b'], junk: ['a'], mixed: ['a'], none: [[], [], [], []],
    });
  } finally { await p.close(); }
});

test('event times: a {dateTime, timeZone} pair resolves to the right instant, shown in Paris time with no zone', async () => {
  const p = await open();
  try {
    const r = await p.page.evaluate(() => {
      const w = (v) => { const x = CapOutlook.when(v); return x && [x.day, x.time, new Date(x.ms).toISOString()]; };
      const keys = (v) => Object.keys(CapOutlook.when(v)).sort();
      return {
        paris: w({ dateTime: '2026-11-30T14:00:00.0000000', timeZone: 'Europe/Paris' }),
        parisSummer: w({ dateTime: '2026-07-01T09:30:00', timeZone: 'Europe/Paris' }),
        windows: w({ dateTime: '2026-11-30T14:00:00.0000000', timeZone: 'Romance Standard Time' }),
        berlin: w({ dateTime: '2026-11-30T14:00:00', timeZone: 'Europe/Berlin' }),
        utc: w({ dateTime: '2026-11-30T14:00:00.0000000', timeZone: 'UTC' }),
        newYork: w({ dateTime: '2026-11-30T20:00:00', timeZone: 'America/New_York' }),
        offset: w('2026-11-30T23:30:00Z'),
        offset2: w({ dateTime: '2026-11-30T14:00:00+02:00' }),
        noZone: w({ dateTime: '2026-11-30T14:00:00' }),
        dateOnly: w({ date: '2026-12-02' }),
        bad: [w(null), w('demain'), w({ dateTime: '2026-13-40T99:00:00', timeZone: 'UTC' }), w({ dateTime: 42 })],
        keys: [keys({ dateTime: '2026-11-30T14:00:00', timeZone: 'UTC' }), keys({ date: '2026-12-02' })],
      };
    });
    assert.deepEqual(r.paris, ['2026-11-30', '14:00', '2026-11-30T13:00:00.000Z']);
    assert.deepEqual(r.parisSummer, ['2026-07-01', '09:30', '2026-07-01T07:30:00.000Z']);
    assert.deepEqual(r.windows, ['2026-11-30', '14:00', '2026-11-30T13:00:00.000Z']);
    assert.deepEqual(r.berlin, ['2026-11-30', '14:00', '2026-11-30T13:00:00.000Z']);
    assert.deepEqual(r.utc, ['2026-11-30', '15:00', '2026-11-30T14:00:00.000Z']); // 14:00 UTC is 15:00 in Paris
    assert.deepEqual(r.newYork, ['2026-12-01', '02:00', '2026-12-01T01:00:00.000Z']); // the Paris day changes: listed on 1 December
    assert.deepEqual(r.offset, ['2026-12-01', '00:30', '2026-11-30T23:30:00.000Z']);
    assert.deepEqual(r.offset2, ['2026-11-30', '13:00', '2026-11-30T12:00:00.000Z']);
    assert.deepEqual(r.noZone, ['2026-11-30', '14:00', '2026-11-30T13:00:00.000Z']);
    assert.deepEqual(r.dateOnly.slice(0, 2), ['2026-12-02', null]);
    assert.deepEqual(r.bad, [null, null, null, null]);
    for (const k of r.keys) assert.deepEqual(k, ['dateTime', 'day', 'ms', 'time', 'timeZone']); // no zone label
  } finally { await p.close(); }
});

test('an all-day event keeps its written date, in any zone or offset: listed on that day on Accueil and Suivi, and inside the 14 days on that day', async () => {
  const events = [
    { id: 'ad-tokyo', subject: 'Point avec Acme', isAllDay: true, start: { dateTime: '2026-12-02T00:00:00.0000000', timeZone: 'Asia/Tokyo' }, end: { dateTime: '2026-12-03T00:00:00.0000000', timeZone: 'Asia/Tokyo' } },
    { id: 'ad-offset', subject: 'Entretien journée offset', isAllDay: true, start: { dateTime: '2026-12-03T00:00:00+02:00' }, end: { dateTime: '2026-12-04T00:00:00+02:00' } },
    // today (27 Nov) in Tokyo starts on 26 Nov in Paris: still listed today, inside the window
    { id: 'ad-today', subject: 'Entretien journée aujourd\'hui', isAllDay: true, start: { dateTime: '2026-11-27T00:00:00', timeZone: 'Asia/Tokyo' }, end: { dateTime: '2026-11-28T00:00:00', timeZone: 'Asia/Tokyo' } },
  ];
  const p = await open({ mcp: { events } });
  try {
    await go(p, 'accueil');
    await p.page.waitForFunction(() => document.querySelectorAll('#interviews [data-interview]').length === 3);
    const st = await p.page.evaluate(() => CapOutlook.getState().events.map((e) => [e.subject, e.day, e.time, e.endTime]));
    assert.deepEqual(st, [
      ['Entretien journée aujourd\'hui', '2026-11-27', null, null],
      ['Point avec Acme', '2026-12-02', null, null],
      ['Entretien journée offset', '2026-12-03', null, null],
    ]);
    const rows = (await p.page.locator('#interviews [data-interview]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    assert.match(rows[0], /Entretien journée aujourd'hui vendredi 27 novembre · Toute la journée/);
    assert.match(rows[1], /Point avec Acme mercredi 2 décembre · Toute la journée/);
    assert.match(rows[2], /Entretien journée offset jeudi 3 décembre · Toute la journée/);
    await go(p, 'suivi');
    await acme(p).locator('.sv-int').waitFor();
    assert.equal((await acme(p).locator('.sv-int').innerText()).replace(/\s+/g, ' ').trim(), 'Entretien mercredi 2 décembre · toute la journée');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// I3: the clock is simulated (manual start, then CapApp.connect under page.clock), the DOM is read directly.
async function openClocked(fake) {
  const p = await openPage(browser, { url: server.url, manualStart: true, reducedMotion: true, fake });
  await p.page.clock.install({ time: new Date(NOW) });
  await p.page.evaluate(() => CapApp.connect());
  return p;
}
const screenText = (p, name) => p.page.evaluate(async (n) => {
  location.hash = n;
  await new Promise((r) => setTimeout(r, 0));
  return document.querySelector(`#screen-${n} .screen-body`).textContent.replace(/\s+/g, ' ');
}, name);

test('a sync cut short before any complete generation: every screen says so, Outlook starts from the meta', async () => {
  const docs = { 'snapshot/meta': structuredClone(DOCS['snapshot/meta']) }; // the parts never arrived
  const p = await openClocked({ db: { docs }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS } });
  try {
    await p.page.clock.runFor(2000);
    assert.match(await screenText(p, 'accueil'), /Chargement/);
    await p.page.clock.runFor(9000);
    const notice = /Synchronisation incomplète — les données seront rétablies à la prochaine session/;
    for (const s of ['accueil', 'offres']) {
      await p.page.clock.runFor(100);
      assert.match(await screenText(p, s), notice, s);
    }
    // no snapshot, so nothing known as sent: #suivi shows Accueil and its notice
    await p.page.evaluate(() => { location.hash = 'suivi'; });
    await p.page.clock.runFor(100);
    assert.equal(await p.page.evaluate(() => location.hash), '#accueil');
    assert.match(await screenText(p, 'accueil'), notice, 'suivi');
    await p.page.clock.runFor(100);
    assert.equal(await p.page.evaluate(() => CapOutlook.getState().mail.status), 'ok'); // matched through the meta's companies
    assert.deepEqual(await p.page.evaluate(() => CapOutlook.getState().messages.map((m) => [m.id, m.company])), [['AAMk-acme-1', 'Acme'], ['AAMk-inconnu-1', null]]);
    const senders = await p.page.evaluate(() => window.__calls.filter((c) => c.ns === 'mcp' && c.args[2] && c.args[2].sender).map((c) => c.args[2].sender));
    assert.deepEqual(senders, ['acme.fr']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an Outlook section still loading 10 s after start says « Outlook ne répond pas pour l\'instant. »', async () => {
  const p = await openClocked({ db: { docs: structuredClone(DOCS) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS, latencyMs: 60000 } });
  try {
    await p.page.clock.runFor(3000);
    assert.equal(await p.page.evaluate(() => CapOutlook.getState().mail.status), 'loading');
    await p.page.clock.runFor(8000);
    const st = await p.page.evaluate(() => CapOutlook.getState());
    assert.deepEqual([st.mail.status, st.calendar.status], ['error', 'error']);
    assert.match(await screenText(p, 'suivi'), /Outlook ne répond pas pour l'instant\./);
    await p.page.clock.runFor(100);
    assert.match(await screenText(p, 'accueil'), /Outlook ne répond pas pour l'instant\./);
    await p.page.clock.runFor(60000); // the answer finally comes: the data replaces the message
    assert.equal(await p.page.evaluate(() => CapOutlook.getState().mail.status), 'ok');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('calendar window across a daylight-saving change: Monday 00:00 and the horizon are Paris midnights', async () => {
  for (const [now, after, beforeAt] of [
    ['2026-03-29T12:00:00+02:00', '2026-03-22T23:00:00.000Z', '2026-04-12T22:00:00.000Z'], // Sunday of the switch
    ['2026-03-30T08:00:00+02:00', '2026-03-29T22:00:00.000Z', '2026-04-13T22:00:00.000Z'], // the Monday after
    ['2026-11-27T23:59:00+01:00', '2026-11-22T23:00:00.000Z', '2026-12-11T23:00:00.000Z'], // late Friday: same as the morning
  ]) {
    const p = await open({ now });
    try {
      await go(p, 'suivi');
      const cal = (await mcpCalls(p)).filter((c) => c.args[1] === 'outlook_calendar_search').map((c) => c.args[2]);
      assert.equal(cal.length, 1, now);
      assert.equal(cal[0].afterDateTime, after, now);
      assert.equal(cal[0].beforeDateTime, beforeAt, now);
    } finally { await p.close(); }
  }
});
