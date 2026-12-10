// Live, read-only Outlook (CapOutlook) against the fake `mcp`: what is watched, how the state reads (sections, reasons,
// messages matched to companies, events in Paris time), and how failures retract the data. The screens that show it
// are rebuilt by Tasks 8 and 11 of the refonte; these tests read CapOutlook.getState() directly.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openPage } from './harness.mjs';
import { fixtureDocs, EMAILS, EVENTS, NOW } from './fixtures.mjs';

const SERVER = 'Microsoft 365';
const TOOLS = ['outlook_email_search', 'outlook_calendar_search'];

let server, browser, DOCS;
// Acme (1) is sent here, so its e-mails (acme.fr) are matched to it.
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
// Waits for the mail section (or `section`) to reach `status` (ok | error | unavailable).
const reach = (p, status, section = 'mail') => p.page.waitForFunction(([s, st]) => globalThis.CapOutlook && CapOutlook.getState()[s].status === st, [section, status]);
const outlook = (p) => p.page.evaluate(() => CapOutlook.getState());
const settle = (p) => p.page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 60)));
const mcpCalls = (p) => p.page.evaluate(() => window.__calls.filter((c) => c.ns === 'mcp'));
const setMcp = (p, patch) => p.page.evaluate((x) => { Object.assign(window.__fake.mcp, x); window.__mcpRefetch(); }, patch);
const acmeSubjects = (p) => p.page.evaluate(() => CapOutlook.getState().messages.filter((m) => m.company === 'Acme').map((m) => m.subject));

for (const shape of ['array', 'blocks']) {
  test(`(${shape} payload): Acme's e-mail is matched to Acme; promo and trailer dropped, the unmatched job e-mail kept without a company`, async () => {
    const p = await open({ mcp: { shape } });
    try {
      await reach(p, 'ok');
      const st = await outlook(p);
      assert.deepEqual(st.messages.map((m) => [m.id, m.company]), [['AAMk-acme-1', 'Acme'], ['AAMk-inconnu-1', null]]);
      assert.equal(st.mail.reason, null);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  });
}

test('mcp unavailable (null): both sections say so, nothing is called', async () => {
  const p = await open({ mcp: { mode: 'null' } });
  try {
    await reach(p, 'unavailable');
    await reach(p, 'unavailable', 'calendar');
    const st = await outlook(p);
    assert.match(st.mail.reason, /Outlook n'est pas accessible depuis cet appareil/);
    assert.deepEqual([st.messages, st.events], [[], []]);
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
test('error from the first delivery: one French reason per error code, no e-mail, no retry', async () => {
  for (const [code, copy] of Object.entries(COPY)) {
    const p = await open({ mcp: { mode: 'error', code } });
    try {
      await reach(p, code === 'not_granted' ? 'unavailable' : 'error');
      const st = await outlook(p);
      assert.match(st.mail.reason, copy, code);
      assert.deepEqual(st.messages, [], code);
      assert.equal((await mcpCalls(p)).filter((c) => c.fn !== 'watchTool').length, 0, `${code}: no retry, no call`);
      assert.deepEqual(p.errors, []);
    } finally { await p.close(); }
  }
});

test('authorization error after a good delivery retracts the data; an error on one watch retracts the whole section', async () => {
  const second = { ...EMAILS[0], id: 'AAMk-acme-2', subject: 'Point d\'étape', receivedDateTime: '2026-11-25T09:00:00Z', webLink: 'https://outlook.office365.com/owa/?ItemID=AAMk-acme-2' };
  const p = await open({ mcp: { storedAt: 1e20, emails: [...EMAILS, second] } }); // an absurd cache stamp must not break the page
  try {
    await reach(p, 'ok');
    await reach(p, 'ok', 'calendar');
    assert.deepEqual(await acmeSubjects(p), ['Suite à notre échange', 'Point d\'étape']);
    const one = (tool, input) => input.query === 'candidature';
    await p.page.evaluate((src) => { Object.assign(window.__fake.mcp, { mode: 'error', code: 'needs_reauth' }); window.__mcpRefetch(new Function(`return ${src}`)()); }, one.toString());
    await reach(p, 'error');
    assert.deepEqual((await outlook(p)).messages, []);
    // that watch recovers without the first e-mail: what the other watches held before the denial stays retracted
    await p.page.evaluate((src) => {
      Object.assign(window.__fake.mcp, { mode: 'ok', emails: window.__fake.mcp.emails.filter((m) => m.id !== 'AAMk-acme-1') });
      window.__mcpRefetch(new Function(`return ${src}`)());
    }, one.toString());
    await reach(p, 'ok');
    assert.deepEqual(await acmeSubjects(p), ['Point d\'étape']);
    // every watch denied: the calendar is retracted too, never retried
    await setMcp(p, { mode: 'error', code: 'needs_reauth' });
    await reach(p, 'error', 'calendar');
    const st = await outlook(p);
    assert.deepEqual([st.messages, st.events], [[], []]);
    assert.match(st.calendar.reason, COPY.needs_reauth);
    assert.equal((await mcpCalls(p)).filter((c) => c.fn !== 'watchTool').length, 0, 'never retried');
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('transient error after a good delivery keeps the data, marked stale with its reason', async () => {
  const p = await open({ mcp: { storedAt: Date.parse('2026-11-27T08:30:00Z') } });
  try {
    await reach(p, 'ok');
    await setMcp(p, { mode: 'error', code: 'server_unavailable', retryable: true });
    await p.page.waitForFunction(() => CapOutlook.getState().mail.stale === true);
    const st = await outlook(p);
    assert.equal(st.mail.status, 'ok');
    assert.match(st.mail.reason, /Outlook ne répond pas pour l'instant\./);
    assert.equal(st.stale, true);
    assert.deepEqual(await acmeSubjects(p), ['Suite à notre échange']); // the data is kept
    await setMcp(p, { mode: 'ok' });
    await p.page.waitForFunction(() => CapOutlook.getState().mail.stale === false);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('approval_required: authorize() calls callTool once with a watch\'s own call and fills the section; refused, nothing', async () => {
  const p = await open({ mcp: { mode: 'error', code: 'approval_required' } });
  try {
    await reach(p, 'error');
    assert.equal((await outlook(p)).mail.canAuthorize, true);
    assert.match((await outlook(p)).mail.reason, /Autorisez l'accès à Outlook pour afficher vos messages\./);
    await settle(p);
    assert.equal((await mcpCalls(p)).filter((c) => c.fn === 'callTool').length, 0, 'a watch never asks for approval');
    const watched = (await mcpCalls(p)).filter((c) => c.fn === 'watchTool' && c.args[1] === 'outlook_email_search').map((c) => JSON.stringify(c.args.slice(0, 3)));
    await p.page.evaluate(() => { window.__fake.mcp.latencyMs = 600000; }); // the watches stay silent: only the callTool result fills it
    await p.page.evaluate(() => CapOutlook.authorize('mail'));
    await reach(p, 'ok');
    assert.deepEqual(await acmeSubjects(p), ['Suite à notre échange']);
    const calls = (await mcpCalls(p)).filter((c) => c.fn === 'callTool');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(0, 2), [SERVER, 'outlook_email_search']);
    assert.ok(watched.includes(JSON.stringify(calls[0].args.slice(0, 3))), 'the same call as one of the watches');
    const inv = (await mcpCalls(p)).filter((c) => c.fn === 'invalidate');
    assert.deepEqual(inv.map((c) => c.args.slice(0, 2)), [[SERVER, 'outlook_email_search']]);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
  const q = await open({ mcp: { mode: 'error', code: 'approval_required', deny: true } });
  try {
    await reach(q, 'error');
    await q.page.evaluate(() => CapOutlook.authorize('mail'));
    await settle(q);
    assert.equal((await mcpCalls(q)).filter((c) => c.fn === 'callTool').length, 1);
    const st = await outlook(q);
    assert.deepEqual([st.mail.status, st.mail.canAuthorize, st.messages], ['error', true, []]);
    assert.deepEqual(q.errors, []);
  } finally { await q.close(); }
});

test('handled messages: a message handled before the page opened reads as handled; nothing is written', async () => {
  const docs = { ...DOCS, 'handled/AAMk-acme-1': { message_id: 'AAMk-acme-1', at: '2026-11-26T10:00:00Z' } };
  const p = await open({ docs });
  try {
    await p.page.waitForFunction(() => CapOutlook.getState().messages.length === 2);
    assert.deepEqual(await p.page.evaluate(() => CapOutlook.getState().messages.map((m) => [m.id, m.handled])), [['AAMk-acme-1', true], ['AAMk-inconnu-1', false]]);
    assert.deepEqual(Object.keys(await p.page.evaluate(() => window.__fake.db.docs)).filter((k) => k.startsWith('handled/')), ['handled/AAMk-acme-1']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('only the two read tools are watched, once per identity, with the documented inputs', async () => {
  const p = await open();
  try {
    await reach(p, 'ok');
    for (const s of ['aujourdhui', 'candidatures', 'offres', 'candidatures']) await p.page.evaluate((h) => { location.hash = h; }, s);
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
    await reach(p, 'ok');
    await settle(p);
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
    assert.equal((await outlook(p)).mail.status, 'ok'); // still ok: no bad_request from a duplicate registration
    assert.deepEqual(await acmeSubjects(p), ['Suite à notre échange']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('empty database: the tabs show their empty state and Outlook is not started', async () => {
  const p = await openPage(browser, { url: server.url, now: NOW, fake: { db: { docs: {} }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS } } });
  try {
    await p.page.waitForFunction(() => document.querySelector('#screen-aujourdhui .screen-body')?.dataset.view === 'gate-empty');
    await settle(p);
    assert.deepEqual(await mcpCalls(p), []);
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

test('an all-day event keeps its written date, in any zone or offset, inside the 14 days on that day', async () => {
  const events = [
    { id: 'ad-tokyo', subject: 'Point avec Acme', isAllDay: true, start: { dateTime: '2026-12-02T00:00:00.0000000', timeZone: 'Asia/Tokyo' }, end: { dateTime: '2026-12-03T00:00:00.0000000', timeZone: 'Asia/Tokyo' } },
    { id: 'ad-offset', subject: 'Entretien journée offset', isAllDay: true, start: { dateTime: '2026-12-03T00:00:00+02:00' }, end: { dateTime: '2026-12-04T00:00:00+02:00' } },
    // today (27 Nov) in Tokyo starts on 26 Nov in Paris: still listed today, inside the window
    { id: 'ad-today', subject: 'Entretien journée aujourd\'hui', isAllDay: true, start: { dateTime: '2026-11-27T00:00:00', timeZone: 'Asia/Tokyo' }, end: { dateTime: '2026-11-28T00:00:00', timeZone: 'Asia/Tokyo' } },
  ];
  const p = await open({ mcp: { events } });
  try {
    await p.page.waitForFunction(() => CapOutlook.getState().events.length === 3);
    const st = await p.page.evaluate(() => CapOutlook.getState().events.map((e) => [e.subject, e.day, e.time, e.endTime]));
    assert.deepEqual(st, [
      ['Entretien journée aujourd\'hui', '2026-11-27', null, null],
      ['Point avec Acme', '2026-12-02', null, null],
      ['Entretien journée offset', '2026-12-03', null, null],
    ]);
    const days = await p.page.evaluate(() => CapUI.upcomingEvents(CapOutlook.getState(), CapUI.today(), 14).map((x) => x.day));
    assert.deepEqual(days, ['2026-11-27', '2026-12-02', '2026-12-03']);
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

test('a sync cut short before any complete generation: the tabs say so, Outlook starts from the meta', async () => {
  const docs = { 'snapshot/meta': structuredClone(DOCS['snapshot/meta']) }; // the parts never arrived
  const p = await openClocked({ db: { docs }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS } });
  try {
    await p.page.clock.runFor(2000);
    assert.match(await screenText(p, 'aujourdhui'), /Chargement/);
    await p.page.clock.runFor(9000);
    const notice = /Synchronisation incomplète — les données seront rétablies à la prochaine session/;
    for (const s of ['aujourdhui', 'offres', 'candidatures', 'documents']) {
      await p.page.clock.runFor(100);
      assert.match(await screenText(p, s), notice, s);
    }
    await p.page.clock.runFor(100);
    assert.equal(await p.page.evaluate(() => CapOutlook.getState().mail.status), 'ok'); // matched through the meta's companies
    assert.deepEqual(await p.page.evaluate(() => CapOutlook.getState().messages.map((m) => [m.id, m.company])), [['AAMk-acme-1', 'Acme'], ['AAMk-inconnu-1', null]]);
    const senders = await p.page.evaluate(() => window.__calls.filter((c) => c.ns === 'mcp' && c.args[2] && c.args[2].sender).map((c) => c.args[2].sender));
    assert.deepEqual(senders, ['acme.fr']);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

test('an Outlook section still loading 10 s after start reads « Outlook ne répond pas pour l\'instant. »', async () => {
  const p = await openClocked({ db: { docs: structuredClone(DOCS) }, mcp: { mode: 'ok', emails: EMAILS, events: EVENTS, latencyMs: 60000 } });
  try {
    await p.page.clock.runFor(3000);
    assert.equal(await p.page.evaluate(() => CapOutlook.getState().mail.status), 'loading');
    await p.page.clock.runFor(8000);
    const st = await p.page.evaluate(() => CapOutlook.getState());
    assert.deepEqual([st.mail.status, st.calendar.status], ['error', 'error']);
    assert.match(st.reason, /Outlook ne répond pas pour l'instant\./);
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
      await p.page.waitForFunction(() => window.__calls.some((c) => c.ns === 'mcp' && c.args[1] === 'outlook_calendar_search'));
      const cal = (await mcpCalls(p)).filter((c) => c.args[1] === 'outlook_calendar_search').map((c) => c.args[2]);
      assert.equal(cal.length, 1, now);
      assert.equal(cal[0].afterDateTime, after, now);
      assert.equal(cal[0].beforeDateTime, beforeAt, now);
    } finally { await p.close(); }
  }
});
