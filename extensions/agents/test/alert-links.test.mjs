import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { postingUrl, alertOffers, emailHtml } from '../alert-links.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'alert-links.mjs');
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const EMAIL = 'camille.test@example.org';
const hw = (target) => `https://emails.hellowork.com/clic/abc/1/def/${b64url(`${EMAIL}\u{1FAA2}${target}`)}`;
const apec = (id) => `https://neomarket.diffusion.apec.fr/r/?id=h1,2,3&amp;e=${b64url(`p1=www.apec.fr&p2=${id}&p3=&xtor=EPR-41`)}&amp;s=sig`;

test('HelloWork tracking links decode to the posting, without the recipient address', () => {
  const url = postingUrl(hw('https://www.hellowork.com/fr-fr/emplois/84206986.html?utm_source=jobalert'));
  assert.equal(url, 'https://www.hellowork.com/fr-fr/emplois/84206986.html');
  assert.equal(postingUrl(hw('https://www.hellowork.com/fr-fr/?utm_content=logoheader')), null);
});

test('APEC tracking links decode to the offer page', () => {
  assert.equal(postingUrl(apec('179963094W')), 'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/179963094W');
  assert.equal(postingUrl(`https://neomarket.diffusion.apec.fr/r/?id=1&e=${b64url('p1=www.apec.fr')}`), null);
});

test('LinkedIn, Indeed, WTTJ and France Travail links are cleaned of tracking', () => {
  assert.equal(postingUrl('https://www.linkedin.com/comm/jobs/view/4499443321/?trackingId=x&refId=y'), 'https://www.linkedin.com/jobs/view/4499443321');
  assert.equal(postingUrl('https://fr.indeed.com/rc/clk?jk=0123456789abcdef&from=ja'), 'https://fr.indeed.com/viewjob?jk=0123456789abcdef');
  assert.equal(postingUrl('https://www.welcometothejungle.com/fr/companies/acme/jobs/sdr_rennes?utm_source=mail'), 'https://www.welcometothejungle.com/fr/companies/acme/jobs/sdr_rennes');
  assert.equal(postingUrl('https://candidat.francetravail.fr/offres/recherche/detail/9616533?at=1'), 'https://candidat.francetravail.fr/offres/recherche/detail/9616533');
  assert.equal(postingUrl('https://www.linkedin.com/comm/jobs/alerts?x=1'), null);
  assert.equal(postingUrl('not a url'), null);
});

test('alertOffers pairs each posting with its card text, once per posting', () => {
  const html = `<a href="${hw('https://www.hellowork.com/fr-fr/?utm_content=logo')}">logo</a>
    <a href="${hw('https://www.hellowork.com/fr-fr/emplois/1001.html')}"> </a>
    <a href="${hw('https://www.hellowork.com/fr-fr/emplois/1001.html')}">Ingénieur d&#39;Affaires H/F</a> Acme &amp; Cie Rennes - 35
    <a href="${hw('https://www.hellowork.com/fr-fr/emplois/1001.html')}">Voir l’offre</a>
    <a href="${hw('https://www.hellowork.com/fr-fr/emplois/1002.html')}">Business Developer</a> Exemple SA Rennes`;
  const r = alertOffers(html);
  assert.equal(r.site, 'hellowork');
  assert.deepEqual(r.offers.map((o) => o.url), ['https://www.hellowork.com/fr-fr/emplois/1001.html', 'https://www.hellowork.com/fr-fr/emplois/1002.html']);
  assert.match(r.offers[0].text, /^Ingénieur d'Affaires H\/F Acme & Cie Rennes - 35/);
  assert.ok(!JSON.stringify(r).includes(EMAIL));
});

test('CLI reads a saved read_resource result and prints no tracking link', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alert-links-'));
  const file = join(dir, 'mail.json');
  writeFileSync(file, JSON.stringify({ subject: 'x', body: { contentType: 'html', content: `<a href="${apec('179819710W')}">Business Developer F/H</a> Exemple` } }));
  const out = JSON.parse(execFileSync(process.execPath, [SCRIPT, '--in', file], { encoding: 'utf8' }));
  assert.equal(out.site, 'apec');
  assert.equal(out.offers[0].url, 'https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/179819710W');
  assert.equal(emailHtml('<p>raw</p>'), '<p>raw</p>');
  assert.match(execFileSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' }), /Usage/);
});
