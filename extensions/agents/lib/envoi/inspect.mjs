// Inspecting an application form in a real browser (spec « Session d'envoi » › Inspecter, and « Résultats de l'essai
// à blanc »): open the posting, check it is still open and is the report's, follow « Postuler », and describe the
// form without typing anything. `reveal` first does the one preliminary step allowed (CV upload or consent to the
// processing of data for this recruitment), then describes the form it reveals.
//   inspectOffer({url, company, role, outDir, mode = 'inspect', prealable = null, files = {}}) -> Inspection
//   Inspection = {url, final_url, http_status, ats, adapter, form_host, form_action_host, verdict, code, label,
//                 prealable, fields, submit, signature, captcha, offsite_non_get, blocked_requests, screenshot,
//                 hops, posted_hosts, detail}
// The verdict fails closed: when in doubt, the form is not simple. `detail` is a short diagnostic in English.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  isAllowedUrl, excludedSite, excludedAts, atsOf, verdictOf, sameOffer, hostOf,
  CLOSED, BOT_WALL, LOGIN_WORDS, LOGIN_PATH, LISTING_SEGMENT,
} from './policy.mjs';
import { MARK, NAV_TIMEOUT, settle, readPage, formFound, prealableOf, prealableField, captchaNow } from './page-read.mjs';
import { launch, openContext, followApply, clickAndWait, uniqueLog } from './browser.mjs';
import { normalizeFields, formSignature } from './fields.mjs';
import { pickAdapter } from './adapters/index.mjs';

export const ENTRY_TIMEOUT = 150_000;
export const CAPTCHA_RECHECK_MS = 3_000;

const firstLine = (e) => String(e?.message || e).split('\n')[0].slice(0, 160);

function detailOf(o, v) {
  if (v.verdict === 'simple') return 'form readable';
  if (v.verdict === 'etape_prealable') return `preliminary step: ${o.prealable.kind}`;
  switch (v.code) {
    case 'illisible':
      if (o.bad_url) return 'URL refused (https:, or http: to the loopback only)';
      if (o.listing) return o.listing;
      if (o.form && !o.form.submit) return 'form without a visible submit button';
      if (o.form) return o.unsafe || 'no adapter reads this form with certainty';
      if (o.mailto) return 'application by e-mail only';
      if (o.refused_submit) return 'the apply button is a form submit button: not clicked';
      if (o.hop_error) return o.hop_error;
      return o.applied_any ? `no application form after ${o.hops.length} hop(s)` : 'no apply link or form found';
    case 'injoignable': return o.error;
    case 'erreur_interne': return o.internal_error;
    case 'delai': return `entry timeout ${Math.round((o.timeout_ms || ENTRY_TIMEOUT) / 1000)}s`;
    case 'ferme': return o.closed ? 'closed wording' : `HTTP ${o.http_status}`;
    case 'bloque': return o.bot_wall || 'bot protection, no form';
    case 'site_compte': case 'site_robots': return `excluded site: ${o.excluded.name}`;
    case 'compte': return o.login_wall || 'password field in the form';
    case 'captcha': return o.captcha[0];
    case 'autre_offre': return 'the page is not the posting of the report (company or role not found)';
    case 'etape_inconnue': return o.prealable?.second ? 'a second preliminary step' : 'preliminary step not supported';
    default: return v.code;
  }
}

function inspection(args, o) {
  const v = verdictOf(o);
  const { captcha = [], offsite_non_get = [], blocked_requests = [], posted_hosts = [] } = o.log || {};
  return {
    url: args.url,
    final_url: o.final_url ?? null,
    http_status: o.http_status ?? null,
    ats: o.ats ?? null,
    adapter: o.adapter ?? null,
    form_host: o.form_host ?? null,
    form_action_host: o.form_action_host ?? null,
    verdict: v.verdict,
    code: v.code,
    label: v.label,
    prealable: o.prealable_done || (o.prealable ? { kind: o.prealable.kind, label: o.prealable.label } : null),
    fields: o.fields || [],
    submit: o.form?.submit ?? null,
    signature: o.signature ?? null,
    captcha: [...new Set([...(o.captcha || []), ...captcha])],
    offsite_non_get,
    blocked_requests,
    screenshot: o.screenshot ?? null,
    hops: (o.hops || []).map((h) => ({ text: h.text, url: h.url })),
    posted_hosts,
    detail: detailOf(o, v),
  };
}

// Does the preliminary step `pre` on the form read in `read`: the CV file, or the consent box, then the step's button.
async function doStep(page, context, read, pre, files, company) {
  const { form, frame } = read.best;
  const field = prealableField(read.best, pre.kind, { company });
  if (!field || !form.submitMark) return { ok: false };
  const el = frame.frame.locator(`[${MARK}-field="${field.mark}"]`).first();
  if (pre.kind === 'cv') {
    await el.setInputFiles(files.cv);
  } else {
    await el.check({ timeout: 5_000 }).catch(async () => { await el.evaluate((x) => { if (!x.checked) x.click(); }); });
    if (!await el.isChecked().catch(() => false)) return { ok: false };
  }
  const c = await clickAndWait(page, context, frame.frame, `[${MARK}-submit="${form.submitMark}"]`);
  return { ok: !c.error, page: c.page };
}

async function observe(browser, args, o, holder) {
  const { url, company, role, outDir, mode, prealable, files } = args;
  const offerHost = hostOf(url);
  const allowed = new Set(mode === 'reveal' ? [offerHost] : []);
  const { context, log } = await openContext(browser, { mode, allowed });
  holder.context = context;
  o.log = log;
  log.visited.add(offerHost);
  let page = await context.newPage();
  let resp = null;
  try {
    resp = await page.goto(url, { waitUntil: 'commit', timeout: NAV_TIMEOUT });
  } catch (e) {
    o.error = `navigation failed: ${firstLine(e)}`;
  }
  if (!o.error) {
    o.http_status = resp ? resp.status() : null;
    await settle(page);
    let r = await readPage(page);
    const first = r.main || { text: '', title: '', h1: '', jobPosting: null, url };
    o.first = { title: first.title, h1: first.h1, jobPosting: first.jobPosting };
    const head = `${first.title} ${first.text.slice(0, 2000)}`;
    if (BOT_WALL.test(head) && (first.textLength < 1500 || (o.http_status && o.http_status >= 403))) o.bot_wall = `challenge page: « ${head.match(BOT_WALL)[0]} » (HTTP ${o.http_status})`;
    else if (o.http_status === 403 || o.http_status === 429) o.bot_wall = `HTTP ${o.http_status}`;
    if (CLOSED.test(first.text)) o.closed = true;
    let lastSeg = '';
    try { lastSeg = decodeURIComponent(new URL(first.url || url).pathname).split('/').filter(Boolean).pop() || ''; } catch { /* keep empty */ }
    if (!first.jobPostingLd && (o.http_status || 200) < 400 && LISTING_SEGMENT.test(lastSeg)) o.listing = `listing page /${lastSeg} (${first.jobLinks} job links, no JobPosting data)`;
    if (!o.bot_wall && !o.closed && !o.listing && !(o.http_status >= 400)) {
      const f = await followApply(page, context, log, { read: r, company });
      ({ page } = f);
      r = f.read;
      Object.assign(o, { hops: f.hops, refused_submit: f.refused_submit, mailto: f.mailto, applied_any: f.applied_any, hop_error: f.hop_error });
      if (f.bot_wall) o.bot_wall = f.bot_wall;
    }

    // The preliminary step: described by `inspect`, done by `reveal` (one step at most, and only the inspected one).
    if (!o.bot_wall && !o.closed && !o.listing && !formFound(r.best?.form)) {
      const pre = prealableOf(r.best, { company });
      if (pre && mode === 'reveal') {
        const known = pre.kind === 'cv' || pre.kind === 'consentement';
        const asked = !prealable || prealable.kind === pre.kind;
        if (known && asked && (pre.kind !== 'cv' || files?.cv)) {
          for (const h of [hostOf(r.best.frame.url), r.best.form.action ? hostOf(r.best.form.action) : null]) if (h) allowed.add(h);
          const s = await doStep(page, context, r, pre, files || {}, company);
          if (s.ok) {
            o.prealable_done = { kind: pre.kind, label: pre.label };
            page = s.page;
            r = await readPage(page);
            if (!formFound(r.best?.form)) {
              const again = prealableOf(r.best, { company });
              if (again) o.prealable = { kind: 'autre', label: again.label, second: true };
            }
          } else {
            o.prealable = { kind: 'autre', label: pre.label };
          }
        } else {
          o.prealable = { kind: 'autre', label: pre.label };
        }
      } else if (pre && (pre.kind !== 'autre' || o.applied_any)) {
        o.prealable = pre;
      }
    }

    o.final_url = page.url();
    const m = r.main || { text: '', title: '', h1: '', jobPosting: null, assets: [] };
    // Captcha: in the DOM of every frame once the scripts ran, then again after a wait (a v3 script can come late).
    o.captcha = r.frames.flatMap((fr) => fr.captcha);
    o.captcha.push(...await captchaNow(page));
    await page.waitForTimeout(CAPTCHA_RECHECK_MS);
    o.captcha.push(...await captchaNow(page));
    // A captcha seen only by its request (a script tag that removed itself) counts too.
    o.captcha.push(...log.captcha);
    o.captcha = [...new Set(o.captcha)];

    if (r.best && (formFound(r.best.form) || (r.best.form.hasPassword && o.applied_any))) {
      o.form = r.best.form;
      o.form_host = hostOf(r.best.frame.url);
      o.form_action_host = r.best.form.action ? hostOf(r.best.form.action) : null;
      o.form_frame_url = r.best.frame.url;
    }
    const anyPassword = r.frames.some((f) => f.visiblePassword);
    const loginText = `${m.title} ${m.text.slice(0, 3000)}`;
    // A login box in the header of the posting is not a wall: only what an apply hop leads to counts.
    let path = '';
    try { path = new URL(page.url()).pathname; } catch { /* keep empty */ }
    if (o.form?.hasPassword) o.login_wall = 'password field in the form';
    else if (o.applied_any && anyPassword && !formFound(o.form)) o.login_wall = 'password field after the apply link';
    else if (!o.form && LOGIN_PATH.test(path) && LOGIN_WORDS.test(loginText)) o.login_wall = `login page (${path.slice(0, 60)})`;

    o.ats = atsOf([o.form_host, o.form_action_host, o.form?.marker, hostOf(page.url()), ...(m.assets || []), ...log.request_hosts, url]);
    o.excluded = [url, o.final_url, o.form_frame_url, ...r.frames.map((f) => f.url)].map(excludedSite).find(Boolean) || excludedAts(o.ats);
    const hosts = [...log.visited];
    o.same_offer = sameOffer({ company, role }, { ...o.first, hosts }) || sameOffer({ company, role }, { title: m.title, h1: m.h1, jobPosting: m.jobPosting, hosts });

    if (o.form && !o.form.hasPassword) {
      const adapter = pickAdapter({ ats: o.ats, form: o.form });
      if (adapter) {
        o.adapter = adapter.name;
        // The role of a field is what the mapping trusts; the posting's company is the only one a consent may name.
        o.fields = normalizeFields(adapter, o.form, { company });
        o.signature = formSignature(o.fields);
        const keys = o.fields.map((f) => f.key);
        if (!o.form.isForm) o.unsafe = 'fields outside a <form>';
        else if (o.form.submitCount !== 1) o.unsafe = `${o.form.submitCount} submit buttons`;
        else if (!o.form.submit || !adapter.submitText.test(o.form.submit)) o.unsafe = 'the submit button does not read as this adapter\'s';
        else if (keys.some((k) => !k || k === 'q:' || /^q:#/.test(k))) o.unsafe = 'a field without a label or a name';
        else if (new Set(keys).size !== keys.length) o.unsafe = 'two fields share a key';
      }
    }
  }
  o.screenshot = 'form.png';
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, o.screenshot), fullPage: true, timeout: 20_000 }).catch(async () => {
    await page.screenshot({ path: join(outDir, o.screenshot), timeout: 10_000 }).catch(() => { o.screenshot = null; });
  });
  if (o.screenshot) o.screenshot = join(outDir, o.screenshot);
  Object.assign(log, uniqueLog(log));
}

/** Inspects the application form of the posting at `url` (see the header). Never types into the form itself. */
export async function inspectOffer({ url, company, role, outDir, mode = 'inspect', prealable = null, files = {}, timeoutMs = ENTRY_TIMEOUT } = {}) {
  if (mode !== 'inspect' && mode !== 'reveal') throw new Error(`unknown mode ${mode}`);
  if (typeof outDir !== 'string' || !outDir) throw new Error('outDir is required');
  const args = { url, company, role, outDir, mode, prealable, files };
  const o = { captcha: [], wall_requests: [], hops: [] };
  // Checked before any browser opens.
  const excluded = excludedSite(url);
  if (excluded) return inspection(args, { ...o, excluded });
  if (!isAllowedUrl(url)) return inspection(args, { ...o, bad_url: true });
  const browser = await launch();
  const holder = { context: null };
  let timer;
  try {
    await Promise.race([
      observe(browser, args, o, holder),
      new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('entry timeout'), { code: 'TIMEOUT' })), timeoutMs); timer.unref?.(); }),
    ]);
  } catch (e) {
    if (e?.code === 'TIMEOUT') Object.assign(o, { timeout: true, timeout_ms: timeoutMs });
    // A local fault (missing file, selector error, browser crash) is not an unreachable site.
    else if (!o.error) o.internal_error = `inspection failed: ${firstLine(e)}`;
    // An error after the page was read is not a verdict: nothing more is trusted.
    o.form = null;
  } finally {
    clearTimeout(timer);
    await holder.context?.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  o.wall_requests = o.log ? [...new Set(o.log.wall_requests)] : [];
  return inspection(args, o);
}
