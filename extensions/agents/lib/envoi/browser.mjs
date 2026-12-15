// The browser of the sender: Playwright loaded as in the dry run, a context whose every request goes through
// requestRule (policy.mjs), and the « postuler / apply » hops (two at most, never a submit button).
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { requestRule, isAllowedUrl, hostOf, CAPTCHA_URL, WALL_URL, BOT_WALL } from './policy.mjs';
import { NAV_TIMEOUT, MARK, settle, readPage, formFound, prealableOf } from './page-read.mjs';

export const MAX_HOPS = 2;

/** Playwright, from the project or from NODE_PATH (`NODE_PATH=$(npm root -g)`); null when absent. */
export async function loadPlaywright() {
  try { return await import('playwright'); } catch { /* fall through to NODE_PATH */ }
  try { return createRequire(import.meta.url)('playwright'); } catch { return null; }
}

// The preinstalled browser of the cloud image, used when the library's own browser is missing (library and browser
// versions differ), as extensions/dashboard/test/page/harness.mjs does.
const PREINSTALLED = '/opt/pw-browsers/chromium';

/** A headless Chromium. Throws when Playwright is missing. */
export async function launch() {
  const pw = await loadPlaywright();
  if (!pw) throw new Error('playwright not found (set NODE_PATH=$(npm root -g))');
  const chromium = pw.chromium || pw.default?.chromium;
  try {
    return await chromium.launch({ headless: true });
  } catch (e) {
    // Only a missing browser binary falls back; any other launch error is reported as it is.
    if (!/executable doesn't exist/i.test(String(e?.message || e)) || !existsSync(PREINSTALLED)) throw e;
    return chromium.launch({ headless: true, executablePath: PREINSTALLED });
  }
}

/**
 * A browser context whose requests follow requestRule({mode, ...}). `allowed` (a Set, kept by reference so the caller
 * can add the form's hosts once known) is used by `submit` and `reveal`. A navigation to a URL isAllowedUrl refuses
 * is aborted in every mode. log = {visited, request_hosts, captcha, wall_requests, offsite_non_get, blocked_requests,
 * posted_hosts}: posted_hosts lists the hosts of the requests other than GET that were let through.
 */
export async function openContext(browser, { mode, allowed = new Set() } = {}) {
  if (!['inspect', 'submit', 'reveal'].includes(mode)) throw new Error(`unknown mode ${mode}`);
  const allowedSet = allowed instanceof Set ? allowed : new Set(allowed || []);
  const log = { visited: new Set(), request_hosts: new Set(), captcha: [], wall_requests: [], offsite_non_get: [], blocked_requests: [], posted_hosts: [] };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'fr-FR', serviceWorkers: 'block', acceptDownloads: false });
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(NAV_TIMEOUT);
  await context.route('**/*', (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method().toUpperCase();
    const host = hostOf(url);
    if (host) log.request_hosts.add(host);
    const isNavigation = req.isNavigationRequest();
    if (!isNavigation && CAPTCHA_URL.test(url)) log.captcha.push(`request ${url.slice(0, 120)}`);
    if (WALL_URL.test(url)) log.wall_requests.push(host);
    if (isNavigation && !isAllowedUrl(url)) {
      log.blocked_requests.push(`${method} ${host || url.split(':')[0]} (navigation, URL refused)`);
      return route.abort('blockedbyclient').catch(() => {});
    }
    const rule = requestRule({ mode, method, host, isNavigation, visited: log.visited, allowed: allowedSet });
    if (rule === 'abort') {
      log.blocked_requests.push(`${method} ${host}${isNavigation ? ' (navigation)' : ''}`);
      return route.abort('blockedbyclient').catch(() => {});
    }
    if (rule === 'record') log.offsite_non_get.push(`${method} ${host}`);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) log.posted_hosts.push(host);
    return route.continue().catch(() => {});
  });
  const watch = (p) => {
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
    p.on('framenavigated', (fr) => { if (fr === p.mainFrame()) { const h = hostOf(fr.url()); if (h) log.visited.add(h); } });
  };
  context.on('page', watch);
  return { context, log };
}

/** Lists without repeats, as the inspection reports them. */
export const uniqueLog = (log) => ({
  captcha: [...new Set(log.captcha)],
  wall_requests: [...new Set(log.wall_requests)],
  offsite_non_get: [...new Set(log.offsite_non_get)],
  blocked_requests: [...new Set(log.blocked_requests)],
  posted_hosts: [...new Set(log.posted_hosts)],
});

/**
 * Clicks the element `selector` of `frame` (a pointer click, else a DOM click when an overlay swallows it), follows a
 * popup, and waits for new fields or a new URL, then settles. -> {page, popup, dom_click, error}
 */
export async function clickAndWait(page, context, frame, selector) {
  const out = { page, popup: false, dom_click: false, error: null };
  try {
    const COUNT = () => document.querySelectorAll('input, select, textarea, iframe').length;
    const inputsBefore = await page.evaluate(COUNT).catch(() => 0);
    const urlBefore = page.url();
    const popupP = context.waitForEvent('page', { timeout: 6_000 }).catch(() => null);
    const target = frame.locator(selector).first();
    await target.click({ timeout: 6_000 }).catch(async () => { out.dom_click = true; await target.evaluate((el) => el.click()); });
    const popup = await popupP;
    if (popup) { out.page = popup; out.popup = true; }
    // A script-rendered form (modal, SPA route) can take seconds after the click: wait for new fields or a new URL.
    await out.page.waitForFunction(([n, u]) => location.href !== u || document.querySelectorAll('input, select, textarea, iframe').length > n, [inputsBefore, urlBefore], { timeout: 10_000, polling: 500 }).catch(() => {});
    await settle(out.page);
  } catch (e) {
    out.error = String(e.message || e).split('\n')[0].slice(0, 120);
  }
  return out;
}

const stepFound = (best, company) => ['cv', 'consentement'].includes(prealableOf(best, { company })?.kind);

/**
 * Follows « postuler / apply » links and buttons until an application form (or a preliminary CV / consent step)
 * shows: two hops at most, never a submit button (readFrame refuses them as candidates). A step seen on the posting
 * page itself stops the hops only when the page offers no apply link: the links are tried first (a cookie banner
 * is not the application). `company` is the posting's company: the only one a consent step may name.
 * -> {page, hops, refused_submit, mailto, read, applied_any, hop_error, bot_wall}
 */
export async function followApply(page, context, log, { read = null, company = null } = {}) {
  const out = { page, hops: [], refused_submit: null, mailto: null, read: read || await readPage(page), applied_any: false, hop_error: null, bot_wall: null };
  const clicked = new Set();
  while (!out.bot_wall && !formFound(out.read.best?.form) && !(out.hops.length && stepFound(out.read.best, company)) && out.hops.length < MAX_HOPS) {
    const pick = out.read.frames.flatMap((fr) => fr.candidates.map((c) => ({ ...c, frame: fr.frame })))
      // Untried first, links before buttons, short texts first. A tried one may be clicked once more:
      // a button clicked before the page's scripts were ready does nothing.
      .sort((a, b) => clicked.has(`${a.text}|${a.href || ''}`) - clicked.has(`${b.text}|${b.href || ''}`) || (b.tag === 'a') - (a.tag === 'a') || a.text.length - b.text.length)[0];
    if (!pick) {
      out.mailto = out.read.frames.map((f) => f.mailto).find(Boolean) || null;
      out.refused_submit = out.read.frames.flatMap((f) => f.refused)[0] || null;
      break;
    }
    clicked.add(`${pick.text}|${pick.href || ''}`);
    out.applied_any = true;
    const hop = { text: pick.text, tag: pick.tag, href: pick.href };
    const c = await clickAndWait(out.page, context, pick.frame, `[${MARK}="${pick.id}"]`);
    out.page = c.page;
    if (c.popup) hop.popup = true;
    if (c.dom_click) hop.dom_click = true;
    if (c.error) hop.error = c.error;
    hop.url = out.page.url();
    out.hops.push(hop);
    if (hop.url.startsWith('chrome-error:')) out.hop_error = `« ${hop.text} » led to an error page${log.blocked_requests.length ? ` (blocked: ${log.blocked_requests[0]})` : ''}`;
    out.read = await readPage(out.page);
    const m = out.read.main;
    if (m && BOT_WALL.test(`${m.title} ${m.text.slice(0, 1500)}`) && m.textLength < 2500) out.bot_wall = `challenge page after hop: « ${`${m.title} ${m.text}`.match(BOT_WALL)[0]} »`;
  }
  return out;
}
