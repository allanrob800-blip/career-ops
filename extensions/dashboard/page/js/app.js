/* Cap — page shell: hash routing (four tabs), the old links, the render coordinator, the stored « réduire les
 * animations », and the offer sheet opened from any tab. Classic script. */
(() => {
  'use strict';
  const ROUTES = ['aujourdhui', 'offres', 'candidatures', 'documents'];
  // old links (bookmarks, notifications): rewritten in place; any other unknown hash shows aujourdhui
  const LEGACY = { accueil: 'aujourdhui', suivi: 'candidatures', messages: 'candidatures', candidatures: 'candidatures' };
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const hashName = () => location.hash.replace(/^#/, '');
  function currentRoute() {
    const h = hashName();
    if (ROUTES.includes(h)) return h;
    return Object.hasOwn(LEGACY, h) ? LEGACY[h] : 'aujourdhui';
  }
  // An old or unknown hash becomes the route's own, without a history entry and without a hashchange.
  function normalizeHash() {
    const h = hashName();
    if (h && h !== currentRoute()) history.replaceState(null, '', `#${currentRoute()}`);
  }

  function render() {
    normalizeHash();
    const route = currentRoute();
    $$('[data-screen]').forEach((el) => { el.hidden = el.dataset.screen !== route; });
    $$('[data-route]').forEach((el) => {
      if (el.dataset.route === route) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    if (globalThis.CapUI && route !== lastRoute) CapUI.closeDialog();
    const entering = route !== lastRoute;
    lastRoute = route;
    paint(entering);
    document.dispatchEvent(new CustomEvent('cap:route', { detail: { route } }));
  }

  // ---- render coordinator: one CapData subscription, the current screen re-renders on change ----
  const DEFAULT_PREFS = { weekly_goal: 3, reduced_motion: false };
  const ctx = {}; // shared screen context; ctx.outlook is the latest CapOutlook state, ctx.wake the latest CapWake.status()
  let lastRoute = null;
  let dataState = null;
  let frame = 0;

  // ---- preferences: the stored doc, plus the choices made here and not yet confirmed by the db ----
  const override = {};
  const prefs = () => ({ ...DEFAULT_PREFS, ...(dataState && dataState.prefs), ...override });
  function applyPrefs(p) {
    const root = document.documentElement;
    if (p.reduced_motion === true) root.dataset.motion = 'reduce'; else delete root.dataset.motion;
  }
  // Drops the overrides the stored prefs now carry.
  function settle(stored) {
    for (const k of Object.keys(override)) if (stored && stored[k] === override[k]) delete override[k];
  }
  // Shows the change at once, then writes settings/prefs. Rejects (and puts the stored value back) on failure.
  function setPrefs(partial) {
    Object.assign(override, partial);
    applyPrefs(prefs());
    schedule();
    let write;
    try { write = globalThis.CapData ? Promise.resolve(CapData.savePrefs(partial)) : Promise.reject(new Error('Base indisponible')); }
    catch (e) { write = Promise.reject(e); }
    return write.then(() => {
      try { settle(CapData.getState().prefs); } catch { /* keep the override until the listener delivers */ }
    }, (err) => {
      for (const [k, v] of Object.entries(partial)) if (override[k] === v) delete override[k];
      applyPrefs(prefs());
      schedule();
      throw err;
    });
  }

  function enter(section) {
    if (!globalThis.CapUI || CapUI.reduced()) return;
    section.classList.remove('is-entering');
    void section.offsetWidth; // restart the CSS animation
    section.classList.add('is-entering');
    clearTimeout(section.__capEnter);
    section.__capEnter = setTimeout(() => section.classList.remove('is-entering'), 1000);
  }

  const view = () => ({ ...(dataState || { status: 'loading', snapshot: null, pending: [] }), prefs: prefs() });
  // ctx.wake: whether the page can wake Claude (CapWake.status()), asked again at each paint, one question at a time;
  // a new answer repaints. Undefined until the first answer.
  let asking = false;
  function askWake() {
    if (asking || !globalThis.CapWake) return;
    asking = true;
    CapWake.status().then((s) => {
      asking = false;
      if (ctx.wake !== s) { ctx.wake = s; schedule(); }
    }, () => { asking = false; });
  }
  function paint(entering) {
    frame = 0;
    askWake();
    const route = currentRoute();
    const section = $('#screen-' + route);
    const body = $('.screen-body', section);
    const screen = (globalThis.Screens || {})[route];
    const v = view();
    if (screen && typeof screen.render === 'function') {
      const before = body.dataset.view;
      try { screen.render(body, v, ctx); }
      catch (e) { console.error('Cap: render failed', e); }
      const now = body.dataset.view || '';
      if ((entering || now !== before) && !now.startsWith('gate-')) enter(section);
    }
    sheet(v);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => paint(false)); };

  // ---- the offer sheet, over whichever tab is shown: CapFiche gets every state (its open sheet stays live), and an
  // application asked for (CapApp.openApp, CapUI.intent.openApp) opens as soon as the snapshot holds it.
  function sheet(v) {
    if (!globalThis.CapFiche) return;
    try {
      CapFiche.refresh(v, ctx); // ctx.wake: the sheet's state lines say when Claude cannot be woken
      const n = globalThis.CapUI ? CapUI.intent.openApp : null;
      if (n == null || !v.snapshot) return;
      delete CapUI.intent.openApp;
      CapFiche.open(n);
    } catch (e) { console.error('Cap: sheet failed', e); }
  }

  // Outlook starts once, with the first snapshot that carries companies (never from a render). Later snapshots
  // and handled-message changes only refresh it: existing watches are never registered again.
  let outlookStarted = false;
  // A sync cut short (status 'incomplete'): no snapshot is complete, so it starts from the stored meta's companies.
  function syncOutlook(s) {
    const snap = s.snapshot || (s.status === 'incomplete' && s.meta ? { companies: s.meta.companies, apps: [] } : null);
    if (!globalThis.CapOutlook || !snap || !Array.isArray(snap.companies)) return;
    const companies = CapOutlook.rank(snap.companies, snap.apps);
    if (outlookStarted) { CapOutlook.update(companies); return; }
    outlookStarted = true;
    CapOutlook.start(companies, (o) => { ctx.outlook = o; schedule(); });
  }

  // ---- opening: <html class="cap-boot"> hides #stage (CSS, motion allowed only) until the first data and the stored
  // prefs are known, so a stored « réduire les animations » is honoured from the first frame. No answer within
  // BOOT_MS: the page shows itself anyway.
  const BOOT_MS = 1000;
  const html = document.documentElement;
  let booted = false;
  function finishBoot() {
    if (booted) return;
    booted = true;
    clearTimeout(bootTimer);
    html.classList.remove('cap-boot');
  }
  const bootTimer = setTimeout(finishBoot, BOOT_MS);
  if (!globalThis.CapUI || CapUI.reduced()) finishBoot();

  function onState(s) {
    dataState = s;
    settle(s.prefs);
    applyPrefs(prefs());
    if (s.status === 'unavailable' || (s.status !== 'loading' && s.prefs_loaded)) finishBoot();
    try { syncOutlook(s); } catch (e) { console.error('Cap: Outlook sync failed', e); }
    schedule();
  }

  window.addEventListener('hashchange', render);

  globalThis.CapApp = {
    ROUTES, currentRoute, render, prefs, setPrefs,
    state: () => dataState,
    setContext(partial) { Object.assign(ctx, partial); schedule(); },
    // Goes to a screen; repaints it when it is already shown (so a pending CapUI.intent is consumed).
    show(route) {
      if (!ROUTES.includes(route)) return;
      if (currentRoute() === route) paint(false); else location.hash = route;
    },
    // Opens the sheet of application `num` over the current tab (no navigation); before the data is there, once it is.
    openApp(num) {
      if (!globalThis.CapUI) return;
      CapUI.intent.openApp = num;
      paint(false);
    },
    // Tests that drive CapData themselves set globalThis.CAP_MANUAL_START before load and call connect().
    connect() { if (globalThis.CapData) CapData.start(onState); },
  };
  render();
  if (!globalThis.CAP_MANUAL_START) CapApp.connect();
})();
