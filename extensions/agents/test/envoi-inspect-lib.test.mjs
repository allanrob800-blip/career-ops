// inspectOffer in headless Chromium against the local test pages of fixtures/envoi/ (no open network): the verdict,
// the fields read per adapter, the captcha loaded late, the preliminary step, and the network rules of `inspect`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { startFixtureServer, startOtherHost } from './envoi-fixtures.mjs';
import { inspectOffer } from '../lib/envoi/inspect.mjs';

const pw = (() => { try { return createRequire(import.meta.url)('playwright'); } catch { return null; } })();
const skip = !pw && 'playwright not installed';

const OFFER = { company: 'Exemple', role: 'Commercial terrain' };
let site, other, dir, n = 0;

before(async () => {
  site = await startFixtureServer();
  other = await startOtherHost();
  dir = mkdtempSync(join(tmpdir(), 'envoi-inspect-lib-'));
});
after(async () => {
  await site?.close();
  await other?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const run = (path, extra = {}) => inspectOffer({ url: `${site.base}${path}`, ...OFFER, outDir: join(dir, String(++n)), ...extra });
const nonGet = (hits) => hits.filter((h) => !/^(GET|HEAD) /.test(h));
const byKey = (r, key) => r.fields.find((f) => f.key === key);

test('teamtailor form is simple, with its keys and roles', { skip }, async () => {
  const r = await run('/teamtailor.html');
  assert.equal(r.verdict, 'simple', JSON.stringify({ code: r.code, detail: r.detail }));
  assert.equal(r.code, null);
  assert.equal(r.adapter, 'Teamtailor');
  assert.equal(r.ats, 'Teamtailor');
  assert.equal(r.submit, 'Envoyer ma candidature');
  assert.equal(r.form_action_host, new URL(site.base).host);
  assert.match(r.signature, /^[0-9a-f]{16}$/);
  assert.equal(byKey(r, 'candidate[email]').role, 'email');
  assert.equal(byKey(r, 'candidate[first_name]').role, 'prenom');
  assert.equal(byKey(r, 'candidate[first_name]').label, 'Prénom');
  assert.equal(byKey(r, 'candidate[first_name]').required, true);
  assert.equal(byKey(r, 'candidate[resume]').role, 'cv');
  const consent = byKey(r, 'candidate[consent_given]');
  assert.equal(consent.role, 'consentement');
  assert.equal(consent.required, true);
  const future = byKey(r, 'candidate[future_jobs_consent]');
  assert.equal(future.role, 'engagement');
  assert.equal(future.required, false);
  const places = byKey(r, 'candidate[locations][]');
  assert.equal(places.type, 'checkbox');
  assert.deepEqual(places.options, ['Exemple-Ville', 'Exemple-sur-Mer']);
  assert.equal(places.label, 'Localisations');
  assert.ok(existsSync(join(dir, String(n), 'form.png')));
  assert.deepEqual(r.captcha, []);
  assert.deepEqual(nonGet(site.hits), []);
});

test('flatchr form behind « Postuler » is simple', { skip }, async () => {
  const r = await run('/flatchr.html');
  assert.equal(r.verdict, 'simple', JSON.stringify({ code: r.code, detail: r.detail }));
  assert.equal(r.adapter, 'Flatchr');
  assert.equal(r.hops.length, 1);
  assert.equal(r.hops[0].text, 'Postuler');
  assert.equal(r.submit, 'Postuler');
  const phone = byKey(r, 'q:telephone');
  assert.ok(phone, r.fields.map((f) => f.key).join(', '));
  assert.equal(phone.role, 'telephone');
  assert.equal(byKey(r, 'q:deposez votre cv').role, 'cv');
  assert.equal(byKey(r, 'q:deposez votre lettre de motivation').role, 'lettre');
  const agent = byKey(r, 'agent_public');
  assert.deepEqual(agent.options, ['Oui', 'Non']);
  assert.equal(agent.label, 'Etes-vous agent public ?');
  assert.equal(agent.required, true);
  assert.deepEqual(nonGet(site.hits), []);
});

test('generic form is read, unreadable structure is illisible', { skip }, async () => {
  const r = await run('/generique.html');
  assert.equal(r.verdict, 'simple', JSON.stringify({ code: r.code, detail: r.detail }));
  assert.equal(r.adapter, 'générique');
  assert.equal(r.ats, null);
  const civ = byKey(r, 'civilite');
  assert.equal(civ.role, 'civilite');
  assert.deepEqual(civ.options, ['Madame', 'Monsieur']);
  assert.equal(civ.label, 'Madame / Monsieur');
  assert.deepEqual(byKey(r, 'disponibilite').options, ['Immédiate', '1 mois', '2 mois', '3 mois', '+ 3 mois']);
  assert.ok(byKey(r, 'salaire').options.includes('35 000€ - 40 000€'));
  assert.equal(byKey(r, 'salaire').required, true);
  // Inside the recognised form, a required privacy-policy box is the recruitment consent.
  assert.equal(byKey(r, 'rgpd').role, 'consentement');
  site.setVariant('illisible');
  try {
    const u = await run('/generique.html');
    assert.equal(u.verdict, 'a_la_main');
    assert.equal(u.code, 'illisible');
    assert.equal(u.adapter, null);
  } finally {
    site.setVariant(null);
  }
});

test('a box label is read in full: a commitment after 600 characters, a text beside the box, a clause over the cap', { skip }, async () => {
  site.setVariant('long');
  try {
    const r = await run('/generique.html');
    assert.equal(r.verdict, 'simple', JSON.stringify({ code: r.code, detail: r.detail }));
    // Plain consent, however long: the one box the sender may tick.
    const plain = byKey(r, 'donnees');
    assert.ok(plain.label.length > 450, String(plain.label.length));
    assert.equal(plain.role, 'consentement');
    // The commitment comes after 600 characters of plain consent: the whole label is read, and it is no consent.
    const rgpd = byKey(r, 'rgpd');
    assert.ok(rgpd.label.length > 600, String(rgpd.label.length));
    assert.match(rgpd.label, /et de recevoir nos offres$/);
    assert.equal(rgpd.role, 'engagement');
    // The text stands beside the box, in an element that is not its <label>.
    const beside = byKey(r, 'suivi');
    assert.match(beside.label, /et de participer à nos enquêtes$/);
    assert.equal(beside.role, 'autre');
    // A clause that reaches the reading cap was cut: no role, whatever its first 2 000 characters say.
    const cut = byKey(r, 'charte');
    assert.ok(cut.label.length >= 1990 && cut.label.length <= 2000, String(cut.label.length));
    assert.equal(cut.role, 'autre');
    // No label, but the page says what the input holds.
    assert.equal(byKey(r, 'champ_7').role, 'nom');
    assert.equal(byKey(r, 'prenom').role, 'prenom');
    assert.deepEqual(nonGet(site.hits), []);
  } finally {
    site.setVariant(null);
  }
});

test('captcha loaded 4 s after load gives captcha', { skip }, async () => {
  // Later than the first read (settle): only the recheck 3 s afterwards can see it.
  const r = await run('/captcha-tardif.html');
  assert.equal(r.verdict, 'a_la_main');
  assert.equal(r.code, 'captcha');
  assert.ok(r.captcha.some((c) => /recaptcha/i.test(c)), r.captcha.join(', '));
});

test('a captcha seen only by its request gives captcha', { skip }, async () => {
  const r = await run('/captcha-requete.html');
  assert.equal(r.code, 'captcha', JSON.stringify({ verdict: r.verdict, captcha: r.captcha }));
  assert.ok(r.captcha.length && r.captcha.every((c) => c.startsWith('request ')), r.captcha.join(', '));
});

test('a cookie banner is not a preliminary step: the « Postuler » link is followed, the banner never ticked', { skip }, async () => {
  site.hits.length = 0;
  const r = await run('/cookie.html');
  assert.equal(r.verdict, 'simple', JSON.stringify({ code: r.code, detail: r.detail }));
  assert.equal(r.prealable, null);
  assert.deepEqual(r.hops.map((h) => h.text), ['Postuler']);
  const v = await run('/cookie.html', { mode: 'reveal', prealable: { kind: 'consentement', label: 'x' } });
  assert.equal(v.verdict, 'simple', JSON.stringify({ code: v.code, detail: v.detail }));
  assert.equal(v.prealable, null);
  assert.equal(v.hops.length, 1);
  assert.deepEqual(nonGet(site.hits), []);
});

test('CV-first page gives etape_prealable cv, reveal uploads it and reads the revealed form', { skip }, async () => {
  const r = await run('/prealable-cv.html');
  assert.equal(r.verdict, 'etape_prealable', JSON.stringify({ code: r.code, detail: r.detail }));
  assert.equal(r.prealable.kind, 'cv');
  assert.deepEqual(nonGet(site.hits), []);
  const cv = join(dir, 'cv.pdf');
  writeFileSync(cv, '%PDF-1.4\n% Camille Test\n');
  const v = await run('/prealable-cv.html', { mode: 'reveal', prealable: r.prealable, files: { cv } });
  assert.equal(v.verdict, 'simple', JSON.stringify({ code: v.code, detail: v.detail }));
  assert.equal(v.prealable.kind, 'cv');
  assert.ok(byKey(v, 'email'), v.fields.map((f) => f.key).join(', '));
  assert.deepEqual(nonGet(site.hits), ['POST /cv-upload']);
  assert.match(site.bodies.at(-1).body, /Camille Test/);
  site.hits.length = 0;
  // A local fault (the CV file is missing) is an internal error, not an unreachable site; nothing is sent.
  const e = await run('/prealable-cv.html', { mode: 'reveal', prealable: r.prealable, files: { cv: join(dir, 'absent.pdf') } });
  assert.deepEqual([e.verdict, e.code], ['a_la_main', 'erreur_interne']);
  assert.deepEqual(nonGet(site.hits), []);
});

test('consent-first page gives etape_prealable consentement', { skip }, async () => {
  const r = await run('/prealable-consentement.html');
  assert.equal(r.verdict, 'etape_prealable', JSON.stringify({ code: r.code, detail: r.detail }));
  assert.equal(r.prealable.kind, 'consentement');
  const v = await run('/prealable-consentement.html', { mode: 'reveal', prealable: r.prealable });
  assert.equal(v.verdict, 'simple', JSON.stringify({ code: v.code, detail: v.detail }));
});

test('a second preliminary step gives etape_inconnue', { skip }, async () => {
  const r = await run('/prealable-double.html');
  assert.equal(r.verdict, 'etape_prealable');
  assert.equal(r.prealable.kind, 'consentement');
  const v = await run('/prealable-double.html', { mode: 'reveal', prealable: r.prealable });
  assert.equal(v.verdict, 'a_la_main');
  assert.equal(v.code, 'etape_inconnue');
  // A reveal whose step is not the inspected one does nothing.
  const w = await run('/prealable-double.html', { mode: 'reveal', prealable: { kind: 'cv', label: 'CV' }, files: { cv: join(dir, 'cv.pdf') } });
  assert.equal(w.code, 'etape_inconnue');
});

test('posting of another company gives autre_offre', { skip }, async () => {
  const r = await run('/autre-offre.html');
  assert.equal(r.verdict, 'a_la_main');
  assert.equal(r.code, 'autre_offre');
});

test('listing page gives illisible', { skip }, async () => {
  const r = await run('/offres');
  assert.equal(r.code, 'illisible');
});

test('closed wording and 404 give ferme', { skip }, async () => {
  assert.equal((await run('/fermee.html')).code, 'ferme');
  const r = await run('/disparue');
  assert.equal(r.code, 'ferme');
  assert.equal(r.http_status, 404);
});

test('login wall gives compte', { skip }, async () => {
  const r = await run('/compte.html');
  assert.equal(r.code, 'compte', JSON.stringify(r.detail));
  assert.equal(r.hops.length, 1);
});

test('excluded site and forbidden URL never open the browser', async () => {
  const r = await inspectOffer({ url: 'https://jobs.ashbyhq.com/exemple/1', ...OFFER, outDir: join(dir, 'x') });
  assert.deepEqual([r.verdict, r.code], ['a_la_main', 'site_robots']);
  assert.equal(r.screenshot, null);
  assert.equal(r.final_url, null);
  assert.equal(existsSync(join(dir, 'x')), false);
  const h = await inspectOffer({ url: 'http://emploi.exemple.fr/offre', ...OFFER, outDir: join(dir, 'y') });
  assert.deepEqual([h.verdict, h.code], ['a_la_main', 'illisible']);
  assert.equal(h.screenshot, null);
  assert.equal(existsSync(join(dir, 'y')), false);
});

test('inspect posts nothing; offsite posts are recorded', { skip }, async () => {
  site.hits.length = 0;
  const r = await run(`/teamtailor.html?beacon=${encodeURIComponent(other.base)}`);
  assert.equal(r.verdict, 'simple');
  assert.deepEqual(nonGet(site.hits), []);
  assert.ok(other.hits.includes('POST /collect'), other.hits.join(', '));
  assert.ok(r.offsite_non_get.includes(`POST ${new URL(other.base).host}`), r.offsite_non_get.join(', '));
});
