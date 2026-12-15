#!/usr/bin/env node
// Dry run (« essai à blanc », step 0 of extensions/docs/specs/2026-12-15-cap-postuler-design.md):
// open each posting in headless Chromium, follow at most two « postuler / apply » links or buttons,
// and describe the application form without touching it.
//   node extensions/agents/envoi-inspect.mjs --in <urls.json> --out <dir> [--only N]...
//   urls.json: [{ "num": 15, "status": "Evaluated", "url": "https://…" }, …]
//   → <dir>/result.json, <dir>/result.md, <dir>/<num>.png
// Read-only: never types, uploads, ticks or submits. Only clicks links/buttons whose text says « apply »,
// never a submit button. A non-GET navigation goes only to a host the tab already visited; other non-GET
// requests (page scripts) pass, and their hosts are recorded: the real sender will block them.
// Spike for the future `envoi.mjs inspect`.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { isMainModule } from '../../lib/is-main-module.mjs';

const USAGE = 'Usage: node extensions/agents/envoi-inspect.mjs --in <urls.json> --out <dir> [--only N]...';
const NAV_TIMEOUT = 40_000;
const ENTRY_TIMEOUT = 150_000;
const MAX_HOPS = 2;

export const CLASSES = ['simple', 'compte_requis', 'captcha', 'bloque', 'ferme', 'illisible', 'pas_une_offre'];
// Sites the design excludes from automatic sending, whatever the form looks like.
export const EXCLUDED_ATS = ['Welcome to the Jungle', 'Ashby', 'Workday', 'Indeed', 'LinkedIn', 'SuccessFactors'];

const ATS = [
  ['Teamtailor', /teamtailor/i],
  ['SmartRecruiters', /smartrecruiters/i],
  ['Recruitee', /recruitee/i],
  ['Flatchr', /flatchr/i],
  ['Werecruit', /werecruit/i],
  ['SuccessFactors', /successfactors|sapsf|jobs2web|rmkcdn/i],
  ['Talentsoft', /talent-?soft|profils\.org/i],
  ['Welcome to the Jungle', /welcometothejungle|wttj/i],
  ['Ashby', /ashbyhq/i],
  ['Workday', /myworkdayjobs|workday\.com/i],
  ['Lever', /lever\.co\b/i],
  ['Greenhouse', /greenhouse\.io/i],
  ['Taleez', /taleez/i],
  ['Jobaffinity', /jobaffinity/i],
  ['Beetween', /beetween/i],
  ['DigitalRecruiters', /digitalrecruiters/i],
  ['Softy', /softy\.pro/i],
  ['Cornerstone', /csod\.com|cornerstoneondemand/i],
  ['iCIMS', /icims/i],
  ['Personio', /personio/i],
  ['JOIN', /\bjoin\.com/i],
  ['Breezy', /breezy\.hr/i],
  ['Magnet.work', /magnet\.work/i],
  ['Indeed', /indeed\./i],
  ['LinkedIn', /linkedin\.com\/jobs|linkedin\.com\/job/i],
];
// Form plugins: only named when no ATS vendor shows anywhere.
const PLUGINS = [
  ['Contact Form 7', /wpcf7/i],
  ['WP Job Manager', /wp-job-manager|job_application_form/i],
  ['Gravity Forms', /gform_|gravityforms/i],
];

// Vendor endpoints only: a page URL that merely contains « captcha » is not a captcha.
const CAPTCHA_URL = /recaptcha|hcaptcha\.com|challenges\.cloudflare\.com\/turnstile|friendlycaptcha|frcapi/i;
// Bot-protection services: their challenge replaces the page.
const WALL_URL = /captcha-delivery\.com|datadome|awswaf\.com|challenges\.cloudflare\.com\/cdn-cgi|perimeterx|px-cdn|incapsula|imperva/i;

export function atsOf(haystacks) {
  for (const list of [ATS, PLUGINS]) {
    for (const h of haystacks) {
      if (!h) continue;
      for (const [name, re] of list) if (re.test(h)) return name;
    }
  }
  return null;
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };

// ---------------------------------------------------------------------------------------------
// In-page reading. Runs inside each frame; must stay self-contained (serialised by Playwright).
// It only reads the DOM, except for one data attribute that tags apply candidates for clicking.
function readFrame(markAttr) {
  const clean = (t, n = 160) => (t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const LABELISH = 'label, legend, [class*="label" i], [class*="question" i], [class*="title" i]';
  const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  // The label-like text nearest above `el` inside its first four ancestors (layouts with the label above the field).
  // A label found below the field is only trusted next to it (first two levels).
  const nearbyLabel = (el, depth = 4) => {
    let a = el.parentElement;
    for (let i = 0; a && i < depth; i++, a = a.parentElement) {
      const ls = [...a.querySelectorAll(LABELISH)].filter((l) => !l.contains(el) && !el.contains(l) && clean(l.innerText) && !l.querySelector('input, select, textarea'));
      const prev = ls.filter((l) => before(l, el)).pop();
      if (prev) return clean(prev.innerText);
      if (ls[0] && i < 2) return clean(ls[0].innerText);
    }
    return '';
  };
  // A hidden file input sits in a drop zone whose short text names it (« Déposez votre CV »).
  const dropZoneText = (el) => {
    let a = el.parentElement;
    for (let i = 0; a && i < 3; i++, a = a.parentElement) {
      const t = clean(a.innerText);
      if (t && t.length <= 120) return t;
      if (t) break;
    }
    return '';
  };
  const labelOf = (el) => {
    if (el.labels && el.labels.length) {
      const t = clean([...el.labels].map((l) => l.innerText || l.textContent).join(' '));
      if (t) return t;
    }
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = clean(lb.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' '));
      if (t) return t;
    }
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'));
    const zone = el.type === 'file' ? dropZoneText(el) : '';
    if (/\bcv\b|curriculum|r[ée]sum|lettre|motivation|cover|photo/i.test(zone)) return zone;
    return nearbyLabel(el) || zone || clean(el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '');
  };
  // Raw required signals; summarise() decides, since some sites put aria-required on optional fields.
  const REQ_MARK = /\*|^\s*requis\b|\((requis|obligatoire)\)/i; // « Requis » is Teamtailor's mark
  const reqFlags = (el, label) => ({
    attr: Boolean(el.required),
    star: REQ_MARK.test(label),
    soft: el.getAttribute('aria-required') === 'true'
      || [el.parentElement, ...(el.labels || [])].some((x) => x && /(^|[\s_-])(required|is-required|required-field|obligatoire)([\s_-]|$)/i.test(x.className || '')),
  });
  // Radios and checkboxes: one field per fieldset, else per smallest ancestor (3 levels at most) holding several of them.
  const groupOf = (el, type) => {
    const fs = el.closest('fieldset, [role="radiogroup"], [role="group"]');
    if (fs) return { key: fs, label: clean(fs.querySelector('legend')?.innerText || fs.getAttribute('aria-label') || '') || nearbyLabel(fs, 2) };
    // Named inputs: the name is the group. Unnamed ones: the smallest ancestor holding only inputs of this
    // type under a question label of its own.
    let a = el.parentElement;
    for (let i = 0; a && i < 6; i++, a = a.parentElement) {
      if (el.name) {
        if (a.querySelectorAll(`input[type="${type}"][name="${CSS.escape(el.name)}"]`).length > 1) return { key: `name:${el.name}`, label: nearbyLabel(a, 2) };
        continue;
      }
      if (a.querySelector(`input:not([type="hidden"]):not([type="${type}"]), select, textarea`)) return null;
      if (a.querySelectorAll(`input[type="${type}"]`).length > 1) {
        const q = [...a.querySelectorAll(LABELISH)].find((l) => !l.querySelector('input') && clean(l.innerText) && before(l, el));
        return q ? { key: a, label: clean(q.innerText) } : null;
      }
    }
    return null;
  };

  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'search']);
  const containers = new Map(); // form element or 'loose' -> fields
  const groups = new Map(); // group element -> field
  const inputs = [...document.querySelectorAll('input, select, textarea')];
  for (const el of inputs) {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;
    if (SKIP_TYPES.has(type)) continue;
    if (el.closest('[role="search"], header, nav')) continue;
    if (/^(q|s|search|keywords?|query)$/i.test(el.name || '')) continue;
    const loose = ['file', 'radio', 'checkbox'].includes(type);
    if (!visible(el) && !(loose && visible(el.parentElement || el))) continue;
    const owner = el.form || 'loose';
    if (!containers.has(owner)) containers.set(owner, []);
    const list = containers.get(owner);
    const label = labelOf(el);
    const g = (type === 'radio' || type === 'checkbox') ? groupOf(el, type) : null;
    if (g) {
      let f = groups.get(g.key);
      if (!f) {
        f = { label: g.label, type, options: [], _req: { attr: false, star: REQ_MARK.test(g.label), soft: false } };
        groups.set(g.key, f);
        list.push(f);
      }
      f.options.push(label);
      const r = reqFlags(el, '');
      f._req.attr ||= r.attr;
      f._req.soft ||= r.soft;
      continue;
    }
    const f = { label, type: el.getAttribute('role') === 'combobox' ? 'combobox' : type, _req: reqFlags(el, label) };
    if (tag === 'select') f.options = [...el.options].map((o) => clean(o.textContent, 80)).filter(Boolean).slice(0, 40);
    if (type === 'file') f.accept = el.getAttribute('accept') || '';
    if (el.name) f.name = el.name;
    list.push(f);
  }

  const SUBMIT_TEXT = /envoyer|soumettre|submit|postuler|valider|candidater|send|apply|je postule|terminer/i;
  const buttonText = (b) => clean(b.innerText || b.value || b.getAttribute('aria-label') || '', 80);
  const summarise = (owner, fields) => {
    // When the form marks required fields with « * », trust the stars over aria-required and CSS classes.
    const stars = fields.some((f) => f._req.star);
    for (const f of fields) { f.required = f._req.attr || f._req.star || (!stars && f._req.soft); delete f._req; }
    let submit = null, action = null, marker = '';
    if (owner !== 'loose') {
      action = owner.getAttribute('action') ? owner.action : null;
      marker = `${owner.id || ''} ${owner.className || ''}`;
      const bs = [...owner.querySelectorAll('button, input[type="submit"], input[type="image"]')]
        .filter((b) => (b.tagName === 'BUTTON' ? (b.getAttribute('type') || 'submit') === 'submit' : true));
      const b = bs.find(visible) || bs[0];
      if (b) submit = buttonText(b) || '(no text)';
      if (!submit) {
        const alt = [...owner.querySelectorAll('button, [role="button"]')].find((x) => visible(x) && SUBMIT_TEXT.test(buttonText(x)));
        if (alt) submit = buttonText(alt);
      }
    } else {
      const alt = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')]
        .find((x) => visible(x) && SUBMIT_TEXT.test(buttonText(x)) && !x.closest('header, nav'));
      if (alt) submit = buttonText(alt);
    }
    const has = (re) => fields.some((f) => re.test(`${f.type} ${f.label} ${f.name || ''}`));
    return {
      fields,
      submit,
      action,
      marker: clean(marker, 200),
      hasEmail: has(/email|e-mail|courriel|mail\b/i),
      hasFile: fields.some((f) => f.type === 'file'),
      hasPassword: fields.some((f) => f.type === 'password'),
      fillable: fields.filter((f) => f.type !== 'password').length,
    };
  };
  const forms = [...containers.entries()].map(([o, f]) => summarise(o, f));
  forms.sort((a, b) => (b.hasFile * 5 + b.hasEmail * 3 + b.fillable) - (a.hasFile * 5 + a.hasEmail * 3 + a.fillable));

  // Captcha markers in the DOM.
  const captcha = [];
  const CAP = /recaptcha|hcaptcha|turnstile|friendlycaptcha|frcapi|captcha/i;
  for (const s of document.querySelectorAll('script[src]')) if (CAP.test(s.src)) captcha.push(`script ${s.src.slice(0, 120)}`);
  for (const f of document.querySelectorAll('iframe[src]')) if (CAP.test(f.src)) captcha.push(`iframe ${f.src.slice(0, 120)}`);
  for (const e of document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile, .frc-captcha, [data-sitekey]')) captcha.push(`widget .${clean(e.className, 60)}`);
  for (const i of document.querySelectorAll('input, textarea')) if (CAP.test(`${i.name} ${i.id}`)) captcha.push(`field ${i.name || i.id}`);
  for (const e of document.querySelectorAll('[class*="captcha" i], [id*="captcha" i]')) captcha.push(`element ${clean(e.id || e.className, 60)}`);

  // Apply links and buttons.
  const APPLY = /postuler|postulez|je postule|candidater|candidatez|d[ée]poser (ma|votre) candidature|\bapply\b|apply now|i'?m interested|je suis int[ée]ress[ée]/i;
  const NOT_APPLY = /linkedin|indeed|google|facebook|smartr|spontan|alert|newsletter|connexion|se connecter|login|sign in|cr[ée]er (un|mon) compte|envoyer|send|submit|soumettre/i;
  const candidates = [];
  const refused = [];
  let mailto = null;
  const els = [...document.querySelectorAll('a, button, [role="button"], [role="link"], input[type="submit"], input[type="button"]')];
  els.forEach((el) => {
    const text = clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '', 80);
    if (!text || text.length > 60 || !APPLY.test(text) || NOT_APPLY.test(text)) return;
    if (!visible(el)) return;
    // Never a submit button: an <input type=submit>, or a <button> inside a form (it may submit it).
    if (el.type === 'submit' || (el.tagName !== 'A' && el.closest('form'))) { refused.push(text); return; }
    const href = el.tagName === 'A' ? el.href : null;
    if (href && /^mailto:/i.test(href)) { mailto = href.replace(/\?.*$/, ''); return; }
    const id = String(candidates.length);
    el.setAttribute(markAttr, id);
    candidates.push({ id, text, tag: el.tagName.toLowerCase(), href });
  });

  const body = document.body ? document.body.innerText || '' : '';
  const jobLinks = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    if (/\/(offres?|jobs?|emplois?|vacanc|postes?|annonces?|careers?)[/-]/i.test(a.pathname) && a.href.split('#')[0] !== location.href.split('#')[0]) jobLinks.add(a.href.split('#')[0]);
  }
  const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].some((s) => /JobPosting/.test(s.textContent || ''));
  const assets = [...document.querySelectorAll('script[src], link[href], meta[name="generator"]')]
    .map((e) => e.src || e.href || e.content || '').filter(Boolean).slice(0, 200);

  return {
    url: location.href,
    title: clean(document.title, 120),
    text: clean(body, 6000).toLowerCase(),
    textLength: body.trim().length,
    forms: forms.slice(0, 3),
    visiblePassword: [...document.querySelectorAll('input[type="password"]')].some(visible),
    captcha: [...new Set(captcha)].slice(0, 10),
    candidates,
    refused: [...new Set(refused)],
    mailto,
    jobLinks: jobLinks.size,
    jobPostingLd: ld,
    assets,
  };
}

// ---------------------------------------------------------------------------------------------
const CLOSED = /(cette |l'|l’)offre (n'est plus|n’est plus|a été pourvue|est expirée|est clôturée|est fermée)|n'est plus (disponible|en ligne)|n’est plus (disponible|en ligne)|offre expirée|offre (clôturée|pourvue)|annonce (expirée|n'est plus)|no longer (available|accepting|open)|job (has )?expired|position has been filled|this job is closed|page (introuvable|non trouvée)|page not found|n'existe (pas ou )?plus|n’existe (pas ou )?plus|pas pu trouver cette offre|offre (introuvable|supprimée)/i;
const BOT_WALL = /just a moment|checking your browser|v[ée]rification de (votre )?navigateur|access denied|acc[eè]s (refus[ée]|interdit)|attention required|verify (that )?you are (a )?human|v[ée]rifiez que vous [eê]tes (un )?humain|request (was )?blocked|pardon our interruption|incapsula|datadome|are you a robot|acc[eè]s temporairement restreint/i;
const LOGIN_WORDS = /connectez-vous|identifiez-vous|se connecter|cr[ée]er (un|votre|mon) compte|sign in|log in|login|mot de passe|password/i;

const IDENTITY = /^(nom|pr[ée]nom|nom complet|full name|first ?name|last ?name|name|surname|nom de famille|e-?mail|adresse e-?mail|email address|courriel|confirm(ation|er)? (de l'|l'|votre )?e-?mail|t[ée]l[ée]phone|phone|mobile|portable|num[ée]ro de t[ée]l[ée]phone|phone number)\b/i;
const CV = /\bcv\b|curriculum|r[ée]sum[ée]|resume/i;
const LETTER = /lettre de motivation|cover letter|motivation/i;
const MESSAGE = /^(votre )?message|commentaire|laissez un message|message pour/i;

const stripStar = (s) => (s || '').replace(/\*/g, '').replace(/\b(Requis|Obligatoire|Required)\b\.?/gi, '').replace(/\s+/g, ' ').trim();

// Required fields a later step must answer: not name, e-mail, phone, CV, cover letter or message.
export function nonIdentityRequired(fields) {
  return (fields || []).filter((f) => {
    if (!f.required) return false;
    const label = stripStar(f.label);
    if (IDENTITY.test(label) || (!label && /email|tel/.test(f.type))) return false;
    if (f.type === 'email' || f.type === 'tel') return false;
    if (CV.test(label) || (f.type === 'file' && !LETTER.test(label))) return false;
    if (LETTER.test(label) || MESSAGE.test(label)) return false;
    return true;
  }).map((f) => ({ label: stripStar(f.label) || f.name || '(no label)', type: f.type, ...(f.options ? { options: f.options } : {}) }));
}

// Decide the class from what was observed. Pure: the tests call it directly.
export function classify(o) {
  if (o.error) return { cls: 'illisible', reason: o.error };
  if (o.http_status === 404 || o.http_status === 410) return { cls: 'ferme', reason: `HTTP ${o.http_status}` };
  if (o.closed) return { cls: 'ferme', reason: `wording: « ${o.closed} »` };
  if (o.bot_wall) return { cls: 'bloque', reason: o.bot_wall };
  if (!o.form && o.wall_requests?.length) return { cls: 'bloque', reason: `bot protection, no form: ${o.wall_requests[0]}` };
  if (o.listing) return { cls: 'pas_une_offre', reason: o.listing };
  const f = o.form;
  if (f) {
    if (f.hasPassword || o.login_wall) return { cls: 'compte_requis', reason: o.login_wall || 'password field in the form' };
    if (o.captcha.length) return { cls: 'captcha', reason: o.captcha[0] };
    if (!f.submit) return { cls: 'illisible', reason: 'form without a visible submit button' };
    return { cls: 'simple', reason: o.ats_excluded ? `form readable, but ${o.ats} is an excluded site` : 'form readable' };
  }
  if (o.login_wall) return { cls: 'compte_requis', reason: o.login_wall };
  if (o.mailto) return { cls: 'illisible', reason: `application by e-mail only (${o.mailto})` };
  if (o.http_status && o.http_status >= 400) return { cls: 'illisible', reason: `HTTP ${o.http_status}` };
  if (o.refused_submit) return { cls: 'illisible', reason: `the apply button « ${o.refused_submit} » is a form submit button: not clicked` };
  if (o.hop_error) return { cls: 'illisible', reason: o.hop_error };
  if (o.captcha.length) return { cls: 'illisible', reason: `no form found (captcha script present: ${o.captcha[0]})` };
  const seen = o.seen_fields?.length ? `; fields seen: ${o.seen_fields.join(', ')}` : '';
  return { cls: 'illisible', reason: `${o.applied_any ? `no application form after ${o.hops.length} hop(s)` : 'no apply link or form found'}${seen}` };
}

// An application form: two fields or more, an e-mail or a file, and no password (a password form is a login box).
const formFound = (f) => f && !f.hasPassword && f.fillable >= 2 && (f.hasEmail || f.hasFile);

async function loadPlaywright() {
  try { return await import('playwright'); } catch { /* fall through to NODE_PATH */ }
  try { return createRequire(import.meta.url)('playwright'); } catch { return null; }
}

async function settle(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: NAV_TIMEOUT }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, document.body ? document.body.scrollHeight : 0)).catch(() => {});
  await page.waitForTimeout(1_500);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}

const MARK = 'data-envoi-inspect';

async function readPage(page) {
  const frames = [];
  for (const fr of page.frames()) {
    try {
      const r = await Promise.race([fr.evaluate(readFrame, MARK), new Promise((_, rej) => setTimeout(() => rej(new Error('read timeout')), 15_000).unref())]);
      frames.push({ frame: fr, isMain: fr === page.mainFrame(), ...r });
    } catch { /* detached or blocked frame */ }
  }
  const main = frames.find((f) => f.isMain) || frames[0] || null;
  let best = null;
  for (const fr of frames) {
    for (const f of fr.forms) {
      const score = f.hasFile * 5 + f.hasEmail * 3 + f.fillable;
      if (!best || score > best.score) best = { score, form: f, frame: fr };
    }
  }
  return { frames, main, best };
}

async function inspectEntry(browser, entry, outDir, onContext = () => {}) {
  const t0 = Date.now();
  const o = { num: entry.num, status: entry.status, url: entry.url, http_status: null, final_url: null, hops: [], captcha: [], wall_requests: [], blocked_requests: [], offsite_non_get: [], form: null };
  const visitedHosts = new Set([hostOf(entry.url)]);
  const requestHosts = new Set();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'fr-FR', serviceWorkers: 'block', acceptDownloads: false });
  onContext(context);
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(NAV_TIMEOUT);
  await context.route('**/*', (route) => {
    const req = route.request();
    const m = req.method();
    const h = hostOf(req.url());
    if (h) requestHosts.add(h);
    const nav = req.isNavigationRequest();
    if (!nav && CAPTCHA_URL.test(req.url())) o.captcha.push(`request ${req.url().slice(0, 120)}`);
    if (WALL_URL.test(req.url())) o.wall_requests.push(h);
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS' || visitedHosts.has(h)) return route.continue();
    if (!nav) { o.offsite_non_get.push(`${m} ${h}`); return route.continue(); }
    o.blocked_requests.push(`${m} ${h} (navigation)`);
    return route.abort('blockedbyclient');
  });
  context.on('page', (p) => {
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
    p.on('framenavigated', (fr) => { if (fr === p.mainFrame()) visitedHosts.add(hostOf(fr.url())); });
  });
  let page = await context.newPage();
  try {
    let resp;
    try {
      resp = await page.goto(entry.url, { waitUntil: 'commit', timeout: NAV_TIMEOUT });
    } catch (e) {
      o.error = `navigation failed: ${String(e.message || e).split('\n')[0].slice(0, 160)}`;
    }
    if (!o.error) {
      o.http_status = resp ? resp.status() : null;
      await settle(page);
      let r = await readPage(page);
      const first = r.main || { text: '', title: '' };
      const head = `${first.title} ${first.text.slice(0, 2000)}`;
      if (BOT_WALL.test(head) && (first.textLength < 1500 || (o.http_status && o.http_status >= 403))) o.bot_wall = `challenge page: « ${head.match(BOT_WALL)[0]} » (HTTP ${o.http_status})`;
      else if (o.http_status === 403 || o.http_status === 429) o.bot_wall = `HTTP ${o.http_status}`;
      const closed = first.text.match(CLOSED);
      if (closed) o.closed = closed[0];
      o.job_posting = first.jobPostingLd;
      o.job_links = first.jobLinks;
      const lastSeg = decodeURIComponent(new URL(first.url || entry.url).pathname).split('/').filter(Boolean).pop() || '';
      if (!o.job_posting && (o.http_status || 200) < 400 && /^(offres?|jobs?|emplois?|offres-d-?emploi|offres-demploi|carrieres?|careers?|recrutement|nous-rejoindre)$/i.test(lastSeg)) o.listing = `listing page /${lastSeg} (${first.jobLinks} job links, no JobPosting data)`;
      const clicked = new Set();
      while (!o.bot_wall && !o.closed && !o.listing && !formFound(r.best?.form) && o.hops.length < MAX_HOPS) {
        const pick = r.frames.flatMap((fr) => fr.candidates.map((c) => ({ ...c, frame: fr.frame })))
          // Untried first, links before buttons, short texts first. A tried one may be clicked once more:
          // a button clicked before the page's scripts were ready does nothing.
          .sort((a, b) => clicked.has(`${a.text}|${a.href || ''}`) - clicked.has(`${b.text}|${b.href || ''}`) || (b.tag === 'a') - (a.tag === 'a') || a.text.length - b.text.length)[0];
        if (!pick) {
          o.mailto = r.frames.map((f) => f.mailto).find(Boolean) || null;
          o.refused_submit = r.frames.flatMap((f) => f.refused)[0] || null;
          break;
        }
        clicked.add(`${pick.text}|${pick.href || ''}`);
        o.applied_any = true;
        const hop = { text: pick.text, tag: pick.tag, href: pick.href };
        try {
          const COUNT = () => document.querySelectorAll('input, select, textarea, iframe').length;
          const inputsBefore = await page.evaluate(COUNT).catch(() => 0);
          const urlBefore = page.url();
          const popupP = context.waitForEvent('page', { timeout: 6_000 }).catch(() => null);
          const target = pick.frame.locator(`[${MARK}="${pick.id}"]`).first();
          // An overlay (cookie banner) can swallow the pointer click: then click the same element through the DOM.
          await target.click({ timeout: 6_000 }).catch(async () => { hop.dom_click = true; await target.evaluate((el) => el.click()); });
          const popup = await popupP;
          if (popup) { page = popup; hop.popup = true; }
          // A script-rendered form (modal, SPA route) can take seconds after the click: wait for new fields or a new URL.
          await page.waitForFunction(([n, u]) => location.href !== u || document.querySelectorAll('input, select, textarea, iframe').length > n, [inputsBefore, urlBefore], { timeout: 10_000, polling: 500 }).catch(() => {});
          await settle(page);
        } catch (e) {
          hop.error = String(e.message || e).split('\n')[0].slice(0, 120);
        }
        hop.url = page.url();
        o.hops.push(hop);
        if (hop.url.startsWith('chrome-error:')) o.hop_error = `« ${hop.text} » led to an error page${o.blocked_requests.length ? ` (blocked: ${o.blocked_requests[0]})` : ''}`;
        r = await readPage(page);
        const m = r.main;
        if (m && BOT_WALL.test(`${m.title} ${m.text.slice(0, 1500)}`) && m.textLength < 2500) o.bot_wall = `challenge page after hop: « ${`${m.title} ${m.text}`.match(BOT_WALL)[0]} »`;
      }
      o.final_url = page.url();
      const m = r.main || { text: '', title: '', assets: [] };
      for (const fr of r.frames) o.captcha.push(...fr.captcha);
      o.captcha = [...new Set(o.captcha)];
      if (r.best && (formFound(r.best.form) || (r.best.form.hasPassword && o.applied_any))) {
        o.form = r.best.form;
        o.form_page_url = r.best.frame.isMain ? page.url() : r.frames.find((f) => f.isMain)?.url;
        o.form_host = hostOf(r.best.frame.url);
        o.form_action_host = r.best.form.action ? hostOf(r.best.form.action) : null;
        o.form_iframe_host = r.best.frame.isMain ? null : hostOf(r.best.frame.url);
      }
      if (!o.form && r.best) o.seen_fields = r.best.form.fields.slice(0, 6).map((f) => `${f.label || '(no label)'} [${f.type}]`.slice(0, 60));
      const anyPassword = r.frames.some((f) => f.visiblePassword);
      const loginText = `${m.title} ${m.text.slice(0, 3000)}`;
      // A login box in the header of the posting is not a wall: only what an apply hop leads to counts.
      const loginPath = /(^|\/)(login|connexion|signin|sign-in|account|compte|mon-compte|auth|register|inscription)(\/|\.|$)/i.test(new URL(page.url()).pathname);
      if (o.form?.hasPassword) o.login_wall = 'password field in the form';
      else if (o.applied_any && anyPassword && !formFound(o.form)) o.login_wall = 'password field after the apply link';
      else if (!o.form && loginPath && LOGIN_WORDS.test(loginText)) o.login_wall = `login page (${new URL(page.url()).pathname.slice(0, 60)})`;
      o.ats = atsOf([o.form_host, o.form_action_host, o.form_iframe_host, o.form?.marker, hostOf(page.url()), ...(m.assets || []), ...requestHosts, entry.url]);
      o.ats_excluded = EXCLUDED_ATS.includes(o.ats);
    }
    o.screenshot = `${entry.num}.png`;
    await page.screenshot({ path: join(outDir, o.screenshot), fullPage: true, timeout: 20_000 }).catch(async () => {
      await page.screenshot({ path: join(outDir, o.screenshot), timeout: 10_000 }).catch(() => { o.screenshot = null; });
    });
  } finally {
    await context.close().catch(() => {});
  }
  o.blocked_requests = [...new Set(o.blocked_requests)];
  o.offsite_non_get = [...new Set(o.offsite_non_get)];
  o.wall_requests = [...new Set(o.wall_requests)];
  const { cls, reason } = classify(o);
  o.class = cls;
  o.reason = reason;
  o.non_identity_required = o.form ? nonIdentityRequired(o.form.fields) : [];
  o.elapsed_ms = Date.now() - t0;
  return o;
}

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderMarkdown(results, when = new Date().toISOString()) {
  const lines = [`# Dry run of application forms (headless Chromium, ${when.slice(0, 10)}, read-only)`, ''];
  lines.push('| num | status | class | ATS | form host | hops | fields (required) | submit | captcha | reason |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of results) {
    const fields = r.form ? `${r.form.fields.length} (${r.form.fields.filter((f) => f.required).length})` : '';
    lines.push(`| ${r.num} | ${esc(r.status)} | ${r.class} | ${esc(r.ats || '')}${r.ats_excluded ? ' (excluded)' : ''} | ${esc(r.form_host || '')} | ${r.hops.map((h) => esc(h.text)).join(' → ')} | ${fields} | ${esc(r.form?.submit || '')} | ${esc(r.captcha[0] || '')} | ${esc(r.reason)} |`);
  }
  lines.push('', '## Totals per class', '');
  for (const c of CLASSES) {
    const nums = results.filter((r) => r.class === c).map((r) => r.num);
    lines.push(`- ${c}: ${nums.length}${nums.length ? ` (${nums.join(', ')})` : ''}`);
  }
  lines.push(`- total: ${results.length}`, '', '## Simple forms: required fields beyond identity, CV, letter and message', '');
  const simple = results.filter((r) => r.class === 'simple');
  if (!simple.length) lines.push('None.');
  for (const r of simple) {
    const q = r.non_identity_required.map((f) => `${f.label} [${f.type}${f.options ? `: ${f.options.slice(0, 8).join(' / ')}` : ''}]`);
    lines.push(`- ${r.num} (${r.ats || 'unknown ATS'}${r.ats_excluded ? ', excluded site' : ''}, form on ${r.form_host}${r.form_action_host && r.form_action_host !== r.form_host ? `, posts to ${r.form_action_host}` : ''}): ${q.length ? q.join('; ') : 'none'}`);
  }
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const a = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--in') a.in = argv[++i];
    else if (argv[i] === '--out') a.out = argv[++i];
    else if (argv[i] === '--only') a.only.push(Number(argv[++i]));
    else return null;
  }
  return a.in && a.out ? a : null;
}

export async function runInspect({ inPath, outDir, only = [], log = () => {} }) {
  const entries = JSON.parse(readFileSync(inPath, 'utf8'));
  if (!Array.isArray(entries) || entries.some((e) => !e || typeof e.url !== 'string' || !/^https?:\/\//.test(e.url))) throw new Error('input must be an array of {num, status, url} with http(s) URLs');
  const pw = await loadPlaywright();
  if (!pw) throw new Error('playwright not found (set NODE_PATH=$(npm root -g))');
  mkdirSync(outDir, { recursive: true });
  const browser = await pw.chromium.launch({ headless: true });
  const results = [];
  try {
    for (const e of entries) {
      if (only.length && !only.includes(e.num)) continue;
      let r;
      let ctx = null;
      try {
        r = await Promise.race([
          inspectEntry(browser, e, outDir, (c) => { ctx = c; }),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`entry timeout ${ENTRY_TIMEOUT / 1000}s`)), ENTRY_TIMEOUT).unref()),
        ]);
      } catch (err) {
        await ctx?.close().catch(() => {}); // stop the abandoned entry
        r = { num: e.num, status: e.status, url: e.url, hops: [], captcha: [], wall_requests: [], blocked_requests: [], offsite_non_get: [], form: null, error: String(err.message || err) };
        Object.assign(r, (({ cls, reason }) => ({ class: cls, reason }))(classify(r)), { non_identity_required: [] });
      }
      log(`${e.num}\t${r.class}\t${r.reason}`);
      results.push(r);
    }
  } finally {
    await browser.close().catch(() => {});
  }
  writeFileSync(join(outDir, 'result.json'), `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(join(outDir, 'result.md'), renderMarkdown(results));
  return results;
}

if (isMainModule(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args) { console.error(USAGE); process.exit(1); }
  runInspect({ inPath: args.in, outDir: args.out, only: args.only, log: (l) => console.log(l) })
    .then(() => process.exit(0))
    .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
}
