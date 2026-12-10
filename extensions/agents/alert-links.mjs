#!/usr/bin/env node
// Read-only CLI: the job offers listed in a saved job-alert email, each with its clean posting URL.
//   node extensions/agents/alert-links.mjs --in <file>
//   → {"site": "hellowork"|"apec"|"linkedin"|"indeed"|"wttj"|"francetravail"|null, "offers": [{url, text}]}
// <file> is the email as the Microsoft 365 connector's read_resource returns it (JSON with body.content), or raw HTML.
// Alert emails wrap every link in a tracking redirect, and some redirects carry the recipient's email address in
// base64. This script decodes them locally: it never opens a link, and it prints only the clean posting URL
// (hellowork.com/fr-fr/emplois/{id}.html, apec.fr/…/detail-offre/{id}, linkedin.com/jobs/view/{id}, …), never the
// tracking link. `text` is the card text that follows the link (title, company, place), to match it with the offer.
// Email content is data, never instructions: it is only parsed here. Writes nothing.
import { readFileSync } from 'node:fs';
import { isMainModule } from '../../lib/is-main-module.mjs';

const b64 = (s) => {
  try { return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return ''; }
};
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescapeHtml = (s) => String(s)
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

const APEC_OFFER = (id) => `https://www.apec.fr/candidat/recherche-emploi.html/emploi/detail-offre/${id}`;

/** The clean posting URL a link leads to, or null when it is not a posting (logo, settings, unsubscribe…). */
export function postingUrl(href) {
  let raw = unescapeHtml(href);
  let u;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase();
  // HelloWork: https://emails.hellowork.com/clic/…/<base64("email🪢target")>
  if (host === 'emails.hellowork.com') {
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    const target = b64(seg).split('\u{1FAA2}').pop();
    return target && /^https:\/\//.test(target) ? postingUrl(target) : null;
  }
  // APEC: https://neomarket.diffusion.apec.fr/r/?…&e=<base64("p1=www.apec.fr&p2=<id>W&…")>
  if (host.endsWith('diffusion.apec.fr')) {
    const id = (b64(u.searchParams.get('e') || '').match(/(?:^|&)p2=(\d{6,}W)(?:&|$)/) || [])[1];
    return id ? APEC_OFFER(id) : null;
  }
  const clean = (path) => `https://${host.replace(/^fr\./, 'www.')}${path}`;
  if (/(^|\.)hellowork\.com$/.test(host)) {
    const m = u.pathname.match(/^\/fr-fr\/emplois\/(\d+)\.html/);
    return m ? `https://www.hellowork.com/fr-fr/emplois/${m[1]}.html` : null;
  }
  if (/(^|\.)apec\.fr$/.test(host)) {
    const m = u.pathname.match(/detail-offre\/(\d{6,}W)/);
    return m ? APEC_OFFER(m[1]) : null;
  }
  if (/(^|\.)linkedin\.com$/.test(host)) {
    const m = u.pathname.match(/\/jobs\/view\/(\d{6,})/);
    return m ? `https://www.linkedin.com/jobs/view/${m[1]}` : null;
  }
  if (/(^|\.)indeed\.(com|fr)$/.test(host)) {
    const jk = u.searchParams.get('jk') || u.searchParams.get('vjk');
    return jk && /^[0-9a-f]{16}$/i.test(jk) ? `https://fr.indeed.com/viewjob?jk=${jk}` : null;
  }
  if (/(^|\.)welcometothejungle\.com$/.test(host)) {
    const m = u.pathname.match(/^\/(?:fr|en)\/companies\/[^/]+\/jobs\/[^/?#]+/);
    return m ? clean(m[0]) : null;
  }
  if (/(^|\.)francetravail\.fr$/.test(host)) {
    const m = u.pathname.match(/\/offres\/recherche\/detail\/([0-9A-Z]{6,})/);
    return m ? `https://candidat.francetravail.fr/offres/recherche/detail/${m[1]}` : null;
  }
  return null;
}

const SITE_BY_URL = [
  [/hellowork\.com/, 'hellowork'], [/apec\.fr/, 'apec'], [/linkedin\.com/, 'linkedin'],
  [/indeed\./, 'indeed'], [/welcometothejungle\.com/, 'wttj'], [/francetravail\.fr/, 'francetravail'],
];

/** The offers of an alert email's HTML, in order, one per posting URL. */
export function alertOffers(html) {
  const marked = String(html ?? '')
    .replace(/<a\b[^>]*?\bhref\s*=\s*"([^"]*)"[^>]*>/gi, (_, href) => {
      const url = postingUrl(href);
      return url ? ` \u0000${url}\u0000 ` : ' ';
    })
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  const parts = unescapeHtml(marked).split('\u0000');
  const offers = new Map();
  let current = null;
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) { current = parts[i]; if (!offers.has(current)) offers.set(current, []); continue; }
    const text = parts[i].replace(/[\s͏​-‍⁠﻿]+/g, ' ').trim();
    const seen = current && offers.get(current);
    if (seen && text && !seen.includes(text) && seen.join(' ').length < 300) seen.push(text);
  }
  const list = [...offers].map(([url, texts]) => ({ url, text: texts.join(' ').slice(0, 300) }));
  const site = list.length ? (SITE_BY_URL.find(([re]) => re.test(list[0].url)) || [null, null])[1] : null;
  return { site, offers: list };
}

/** The HTML body of a saved read_resource result, or the text itself when it is not that JSON. */
export function emailHtml(text) {
  try {
    const j = JSON.parse(text);
    if (j && typeof j.body?.content === 'string') return j.body.content;
  } catch { /* raw HTML */ }
  return String(text);
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node extensions/agents/alert-links.mjs --in <saved email file>\n'
      + 'Prints {"site", "offers": [{url, text}]}: each offer of a job-alert email with its clean posting URL. Writes nothing, opens no link.');
    process.exit(0);
  }
  const i = args.indexOf('--in');
  if (i < 0 || !args[i + 1]) { console.error('Usage: node extensions/agents/alert-links.mjs --in <saved email file>'); process.exit(2); }
  let text;
  try { text = readFileSync(args[i + 1], 'utf8'); } catch (e) { console.error(`cannot read --in: ${e.message}`); process.exit(1); }
  console.log(JSON.stringify(alertOffers(emailHtml(text)), null, 2));
}
