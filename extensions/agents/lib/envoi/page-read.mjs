// Reading a page in the browser: the forms and their fields, the apply links, the captcha markers, the posting's
// title. Moved from the dry run (envoi-inspect.mjs) without changing how it reads fields. Additions: each field,
// submit button and apply candidate carries a data attribute (a « mark ») so the sender can find it again; a form
// says whether it is a real <form> and how many submit buttons it has; the page gives its h1 and the JSON-LD
// JobPosting title and company. The label of a checkbox or a radio button is read in full (BOX_LABEL_CAP): the
// commitment of a consent clause often comes last. A label that reaches its cap gets no role (fields.mjs).
import { CV, isRecruitmentConsent, stripStar, reachedCap, LABEL_CAP, BOX_LABEL_CAP } from './fields.mjs';

export const NAV_TIMEOUT = 40_000;
export const MARK = 'data-envoi-inspect';

// ---------------------------------------------------------------------------------------------
// In-page reading. Runs inside each frame; must stay self-contained (serialised by Playwright).
// It only reads the DOM, except for the data attributes that mark fields, submit buttons and apply candidates.
// `arg`: the mark attribute, or {mark, cap, boxCap} with the lengths labels are read up to (a box: checkbox, radio).
export function readFrame(arg) {
  const markAttr = typeof arg === 'string' ? arg : arg.mark;
  const LABEL_MAX = (typeof arg === 'object' && arg.cap) || 160;
  const BOX_MAX = (typeof arg === 'object' && arg.boxCap) || 2000;
  const FIELD = `${markAttr}-field`;
  const OPT = `${markAttr}-opt`;
  const SUBMIT = `${markAttr}-submit`;
  for (const a of [markAttr, FIELD, OPT, SUBMIT]) for (const e of document.querySelectorAll(`[${a}]`)) e.removeAttribute(a);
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
  const nearbyLabel = (el, depth = 4, cap = LABEL_MAX) => {
    let a = el.parentElement;
    for (let i = 0; a && i < depth; i++, a = a.parentElement) {
      const ls = [...a.querySelectorAll(LABELISH)].filter((l) => !l.contains(el) && !el.contains(l) && clean(l.innerText) && !l.querySelector('input, select, textarea'));
      const prev = ls.filter((l) => before(l, el)).pop();
      if (prev) return clean(prev.innerText, cap);
      if (ls[0] && i < 2) return clean(ls[0].innerText, cap);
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
  const labelOf = (el, cap = LABEL_MAX) => {
    if (el.labels && el.labels.length) {
      const t = clean([...el.labels].map((l) => l.innerText || l.textContent).join(' '), cap);
      if (t) return t;
    }
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = clean(lb.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' '), cap);
      if (t) return t;
    }
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'), cap);
    const zone = el.type === 'file' ? dropZoneText(el) : '';
    if (/\bcv\b|curriculum|r[ée]sum|lettre|motivation|cover|photo/i.test(zone)) return zone;
    return nearbyLabel(el, 4, cap) || zone || clean(el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '', cap);
  };
  // Raw required signals; summarise() decides, since some sites put aria-required on optional fields.
  // The mark is looked for where it always was, at the head of the label: a « * » deep in a long clause is a footnote.
  const REQ_MARK = /\*|^\s*requis\b|\((requis|obligatoire)\)/i; // « Requis » is Teamtailor's mark
  const marked = (label) => REQ_MARK.test(label.slice(0, LABEL_MAX));
  const reqFlags = (el, label) => ({
    attr: Boolean(el.required),
    star: marked(label),
    soft: el.getAttribute('aria-required') === 'true'
      || [el.parentElement, ...(el.labels || [])].some((x) => x && /(^|[\s_-])(required|is-required|required-field|obligatoire)([\s_-]|$)/i.test(x.className || '')),
  });
  // Radios and checkboxes: one field per fieldset, else per smallest ancestor (3 levels at most) holding several of them.
  const groupOf = (el, type) => {
    const fs = el.closest('fieldset, [role="radiogroup"], [role="group"]');
    if (fs) return { key: fs, label: clean(fs.querySelector('legend')?.innerText || fs.getAttribute('aria-label') || '', BOX_MAX) || nearbyLabel(fs, 2, BOX_MAX) };
    // Named inputs: the name is the group. Unnamed ones: the smallest ancestor holding only inputs of this
    // type under a question label of its own.
    let a = el.parentElement;
    for (let i = 0; a && i < 6; i++, a = a.parentElement) {
      if (el.name) {
        if (a.querySelectorAll(`input[type="${type}"][name="${CSS.escape(el.name)}"]`).length > 1) return { key: `name:${el.name}`, label: nearbyLabel(a, 2, BOX_MAX) };
        continue;
      }
      if (a.querySelector(`input:not([type="hidden"]):not([type="${type}"]), select, textarea`)) return null;
      if (a.querySelectorAll(`input[type="${type}"]`).length > 1) {
        const q = [...a.querySelectorAll(LABELISH)].find((l) => !l.querySelector('input') && clean(l.innerText) && before(l, el));
        return q ? { key: a, label: clean(q.innerText, BOX_MAX) } : null;
      }
    }
    return null;
  };

  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'search']);
  const containers = new Map(); // form element or 'loose' -> fields
  const containerIds = new Map(); // form element or 'loose' -> index (the first part of a field mark)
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
    if (!containers.has(owner)) { containers.set(owner, []); containerIds.set(owner, containerIds.size); }
    const list = containers.get(owner);
    const box = type === 'radio' || type === 'checkbox';
    const label = labelOf(el, box ? BOX_MAX : LABEL_MAX);
    const g = box ? groupOf(el, type) : null;
    if (g) {
      let f = groups.get(g.key);
      if (!f) {
        f = { label: g.label, type, options: [], mark: `${containerIds.get(owner)}.${list.length}`, _req: { attr: false, star: marked(g.label), soft: false } };
        if (el.name) f.name = el.name;
        groups.set(g.key, f);
        list.push(f);
      }
      el.setAttribute(FIELD, f.mark);
      el.setAttribute(OPT, String(f.options.length));
      f.options.push(label);
      const r = reqFlags(el, '');
      f._req.attr ||= r.attr;
      f._req.soft ||= r.soft;
      continue;
    }
    const f = { label, type: el.getAttribute('role') === 'combobox' ? 'combobox' : type, mark: `${containerIds.get(owner)}.${list.length}`, _req: reqFlags(el, label) };
    el.setAttribute(FIELD, f.mark);
    if (tag === 'select') f.options = [...el.options].map((o) => clean(o.textContent, 80)).filter(Boolean).slice(0, 40);
    if (type === 'file') f.accept = el.getAttribute('accept') || '';
    if (el.name) f.name = el.name;
    // What the page says the input holds (given-name, family-name, email, tel…): fields.mjs reads it for the role.
    if (el.getAttribute('autocomplete')) f.autocomplete = clean(el.getAttribute('autocomplete'), 60);
    list.push(f);
  }

  const SUBMIT_TEXT = /envoyer|soumettre|submit|postuler|valider|candidater|send|apply|je postule|terminer/i;
  const buttonText = (b) => clean(b.innerText || b.value || b.getAttribute('aria-label') || '', 80);
  const summarise = (owner, fields) => {
    // When the form marks required fields with « * », trust the stars over aria-required and CSS classes.
    const stars = fields.some((f) => f._req.star);
    for (const f of fields) { f.required = f._req.attr || f._req.star || (!stars && f._req.soft); delete f._req; }
    const id = String(containerIds.get(owner));
    let submit = null, action = null, marker = '', submitEl = null, submitCount = 0;
    if (owner !== 'loose') {
      action = owner.getAttribute('action') ? owner.action : null;
      marker = `${owner.id || ''} ${owner.className || ''}`;
      const bs = [...owner.querySelectorAll('button, input[type="submit"], input[type="image"]')]
        .filter((b) => (b.tagName === 'BUTTON' ? (b.getAttribute('type') || 'submit') === 'submit' : true));
      const shown = bs.filter(visible);
      submitCount = shown.length;
      submitEl = shown[0] || bs[0] || null;
      if (submitEl) submit = buttonText(submitEl) || '(no text)';
      if (!submit) {
        const alts = [...owner.querySelectorAll('button, [role="button"]')].filter((x) => visible(x) && SUBMIT_TEXT.test(buttonText(x)));
        submitCount = alts.length;
        submitEl = alts[0] || null;
        if (submitEl) submit = buttonText(submitEl);
      }
    } else {
      const alts = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')]
        .filter((x) => visible(x) && SUBMIT_TEXT.test(buttonText(x)) && !x.closest('header, nav'));
      submitCount = alts.length;
      submitEl = alts[0] || null;
      if (submitEl) submit = buttonText(submitEl);
    }
    if (submitEl) submitEl.setAttribute(SUBMIT, id);
    // On the head of the label, as before: a long clause that mentions an e-mail is not an e-mail field.
    const has = (re) => fields.some((f) => re.test(`${f.type} ${f.label.slice(0, LABEL_MAX)} ${f.name || ''}`));
    return {
      fields,
      submit,
      submitMark: submitEl ? id : null,
      submitCount,
      isForm: owner !== 'loose',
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
  const ldScripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
  const ld = ldScripts.some((s) => /JobPosting/.test(s.textContent || ''));
  // The first JobPosting of the JSON-LD: its title and hiring organisation.
  let jobPosting = null;
  const visit = (x, depth = 0) => {
    if (!x || jobPosting || depth > 4 || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach((y) => visit(y, depth + 1)); return; }
    const t = x['@type'];
    if (t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'))) {
      const org = x.hiringOrganization;
      jobPosting = {
        title: clean(typeof x.title === 'string' ? x.title : '', 200) || null,
        org: clean(typeof org === 'string' ? org : (org && typeof org.name === 'string' ? org.name : ''), 200) || null,
      };
      return;
    }
    if (x['@graph']) visit(x['@graph'], depth + 1);
  };
  for (const s of ldScripts) { try { visit(JSON.parse(s.textContent || 'null')); } catch { /* invalid JSON-LD */ } }
  const assets = [...document.querySelectorAll('script[src], link[href], meta[name="generator"]')]
    .map((e) => e.src || e.href || e.content || '').filter(Boolean).slice(0, 200);
  const h1 = document.querySelector('h1');

  return {
    url: location.href,
    title: clean(document.title, 120),
    h1: h1 ? clean(h1.innerText, 200) : '',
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
    jobPosting,
    assets,
  };
}

// In-page captcha check (self-contained): the DOM markers of readFrame, plus the captcha libraries' globals.
function captchaMarkers() {
  const clean = (t, n = 60) => (t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const out = [];
  const CAP = /recaptcha|hcaptcha|turnstile|friendlycaptcha|frcapi|captcha/i;
  for (const s of document.querySelectorAll('script[src]')) if (CAP.test(s.src)) out.push(`script ${s.src.slice(0, 120)}`);
  for (const f of document.querySelectorAll('iframe[src]')) if (CAP.test(f.src)) out.push(`iframe ${f.src.slice(0, 120)}`);
  for (const e of document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile, .frc-captcha, [data-sitekey]')) out.push(`widget .${clean(e.className)}`);
  for (const i of document.querySelectorAll('input, textarea')) if (CAP.test(`${i.name} ${i.id}`)) out.push(`field ${i.name || i.id}`);
  for (const e of document.querySelectorAll('[class*="captcha" i], [id*="captcha" i]')) out.push(`element ${clean(e.id || e.className)}`);
  for (const g of ['grecaptcha', 'hcaptcha', 'turnstile', 'friendlyChallenge']) if (typeof window[g] !== 'undefined') out.push(`window ${g}`);
  return out;
}

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timeout`)), ms).unref())]);

/** The captcha markers of every frame of the page, now: DOM markers and window.grecaptcha / hcaptcha / turnstile / friendlyChallenge. */
export async function captchaNow(page) {
  const out = [];
  for (const fr of page.frames()) {
    try { out.push(...await withTimeout(fr.evaluate(captchaMarkers), 10_000, 'captcha read')); } catch { /* detached or blocked frame */ }
  }
  return [...new Set(out)];
}

export async function settle(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: NAV_TIMEOUT }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, document.body ? document.body.scrollHeight : 0)).catch(() => {});
  await page.waitForTimeout(1_500);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
}

/** Every frame read: {frames: [{frame, isMain, ...readFrame}], main, best: {score, form, frame} | null}. */
export async function readPage(page) {
  const frames = [];
  for (const fr of page.frames()) {
    try {
      const r = await withTimeout(fr.evaluate(readFrame, { mark: MARK, cap: LABEL_CAP, boxCap: BOX_LABEL_CAP }), 15_000, 'read');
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

/** An application form: two fields or more, an e-mail or a file, and no password (a password form is a login box). */
export const formFound = (f) => Boolean(f) && !f.hasPassword && f.fillable >= 2 && (f.hasEmail || f.hasFile);

const optionsText = (f) => [f.label, ...(Array.isArray(f.options) ? f.options : [])].join(' ');
const isCvField = (f) => f.type === 'file' && CV.test(stripStar(f.label));
// One box, read in full, whose whole label is the consent to the processing of data for this application.
const isConsentBox = (f, company) => f.type === 'checkbox' && (!f.options || f.options.length <= 1) && !reachedCap(f)
  && isRecruitmentConsent(stripStar(optionsText(f)), { company });

/**
 * The preliminary step the best form stands for, or null: a real <form> with exactly one submit button inside it,
 * that is not an application form (formFound false), with one or two fields and no e-mail. `cv`: a file field
 * labelled as a CV; `consentement`: a box of consent to the processing of data for this application; else `autre`.
 * `company` is the posting's company: the only one a consent may name (fields.mjs).
 */
export function prealableOf(best, { company } = {}) {
  const form = best?.form;
  if (!form || form.isForm !== true || form.submitCount !== 1 || !form.submitMark) return null;
  if (formFound(form) || form.hasEmail || form.hasPassword) return null;
  const fields = form.fields || [];
  if (fields.length < 1 || fields.length > 2) return null;
  const cv = fields.find(isCvField);
  if (cv) return { kind: 'cv', label: stripStar(cv.label) };
  const box = fields.find((f) => isConsentBox(f, company));
  if (box) return { kind: 'consentement', label: stripStar(optionsText(box)) };
  return { kind: 'autre', label: stripStar(fields[0].label) || stripStar(fields[0].name) || '' };
}

/** The raw field a preliminary step of `kind` acts on (with its page mark), or null. */
export function prealableField(best, kind, { company } = {}) {
  const fields = best?.form?.fields || [];
  if (kind === 'cv') return fields.find(isCvField) || null;
  if (kind === 'consentement') return fields.find((f) => isConsentBox(f, company)) || null;
  return null;
}
