/* Cap — page shell: hash routing (three tabs), navigation, render coordinator, stored preferences, the morning screen's
 * opening and leaving. Classic script. */
(() => {
  'use strict';
  const ROUTES = ['accueil', 'offres', 'suivi'];
  // old links (bookmarks, notifications); any other unknown hash shows accueil
  const LEGACY = { candidatures: 'offres', messages: 'suivi' };
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  function currentRoute() {
    const h = location.hash.replace(/^#/, '');
    if (ROUTES.includes(h)) return h;
    return Object.hasOwn(LEGACY, h) ? LEGACY[h] : 'accueil';
  }

  function render() {
    leaveClosedSuivi();
    const route = currentRoute();
    const morningOpen = morning.phase === 'open';
    $$('[data-screen]').forEach((el) => { el.hidden = morningOpen || el.dataset.screen !== route; });
    if (matinEl) matinEl.hidden = !morningOpen;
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
  const ACCENTS = ['corail', 'vert-eau', 'violet', 'bleu', 'ambre']; // the only values that reach data-accent
  const DEFAULT_PREFS = { weekly_goal: 3, accent: 'bleu', reduced_motion: false };
  const ctx = {}; // shared screen context; ctx.outlook is the latest CapOutlook state
  let lastRoute = null;
  let dataState = null;
  let frame = 0;

  // ---- preferences: the stored doc, plus the choices made here and not yet confirmed by the db ----
  const override = {};
  const prefs = () => ({ ...DEFAULT_PREFS, ...(dataState && dataState.prefs), ...override });
  function applyPrefs(p) {
    const root = document.documentElement;
    // whitelist: a stored value outside ACCENTS (unknown or hostile) falls back to the default accent
    if (ACCENTS.includes(p.accent)) root.dataset.accent = p.accent; else delete root.dataset.accent;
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

  function paint(entering) {
    frame = 0;
    if (morning.phase === 'open') { paintMorning(false); return; }
    const route = currentRoute();
    const section = $('#screen-' + route);
    const body = $('.screen-body', section);
    const screen = (globalThis.Screens || {})[route];
    if (!screen || typeof screen.render !== 'function') return;
    const before = body.dataset.view;
    const view = { ...(dataState || { status: 'loading', snapshot: null, pending: [] }), prefs: prefs() };
    try { screen.render(body, view, ctx); }
    catch (e) { console.error('Cap: render failed', e); }
    const now = body.dataset.view || '';
    if ((entering || now !== before) && !now.startsWith('gate-')) enter(section);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => paint(false)); };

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

  // ---- opening: <html class="cap-boot"> hides #stage (CSS, motion allowed only) until the first data, the stored
  // prefs and the last visit are known, so the page opens on the right screen (the morning screen or a tab) with a
  // stored « réduire les animations » honoured. No answer within BOOT_MS: the page shows itself anyway. The morning
  // screen is the only opening animation.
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

  // ---- the morning screen: decided once, at the first state that has the snapshot, the prefs and the last visit,
  // and only when the page opened on Accueil (a deep link to a tab goes straight there). It closes when the candidate
  // leaves it (its button, a tab, Escape, any navigation): that is when the visit is recorded, never at opening, so
  // closing the page during the animation shows it again next time.
  const matinEl = $('#matin');
  const morning = { phase: 'wait', visitAt: null, now: 0 }; // wait → open → done
  const morningView = () => ({ ...(dataState || {}), outlook: ctx.outlook });
  function decideMorning(s) {
    if (morning.phase !== 'wait') return;
    if (!globalThis.CapMatin || !matinEl || (s.status !== 'ok' && s.status !== 'loading')) { morning.phase = 'done'; return; }
    if (s.status !== 'ok' || !s.visit_loaded || !s.prefs_loaded) return;
    const now = Date.now();
    let show = false;
    try { show = currentRoute() === 'accueil' && CapMatin.shouldShow(morningView(), now); } catch (e) { console.error('Cap: morning screen failed', e); }
    if (!show) { morning.phase = 'done'; return; }
    morning.phase = 'open';
    morning.visitAt = s.visit ? s.visit.at : null;
    morning.now = now;
    render();
    paintMorning(true);
  }
  // A live update that leaves every group empty closes the screen on Accueil without recording the visit (the
  // candidate has not seen anything; never a screen with only its title and buttons).
  function paintMorning(play) {
    let drawn = true;
    try { drawn = CapMatin.render(matinEl, morningView(), { visitAt: morning.visitAt, now: morning.now, play }) !== false; }
    catch (e) { console.error('Cap: morning screen failed', e); }
    if (!drawn) leaveMorning('accueil', { save: false });
  }
  // Leaves the morning screen for a tab and records the visit (at leaving time). A failed write is not an error to
  // show: the screen comes back at the next opening.
  function leaveMorning(route, { save = true } = {}) {
    if (morning.phase !== 'open') return;
    morning.phase = 'done';
    const hadFocus = matinEl.contains(document.activeElement);
    clearTimeout(matinEl.__capMatin);
    matinEl.classList.remove('is-playing');
    if (save && globalThis.CapData) CapData.saveVisit(new Date().toISOString()).catch(() => {});
    if (ROUTES.includes(route) && currentRoute() !== route) location.hash = route;
    render(); // at once (the hashchange that follows repaints nothing new), so the focus can land on the tab's title
    const h1 = $(`#h-${currentRoute()}`);
    if (h1 && hadFocus) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); }
  }
  if (matinEl) {
    matinEl.addEventListener('click', (e) => {
      if (morning.phase !== 'open') return;
      if (e.target.closest('[data-m-leave]')) { leaveMorning('accueil'); return; }
      if (e.target.closest('[data-m-replay]')) { CapMatin.replay(matinEl); return; }
      const o = e.target.closest('[data-open]');
      if (o) { const num = Number(o.dataset.open); if (Number.isInteger(num)) CapApp.openApp(num); }
    });
  }
  // a tab leaves the morning screen, its own included (a click on the current tab changes no hash)
  const nav = $('#nav');
  if (nav) nav.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-route]');
    if (!a || morning.phase !== 'open') return;
    e.preventDefault();
    leaveMorning(a.dataset.route);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || morning.phase !== 'open' || e.defaultPrevented) return;
    if (document.querySelector('.dlg, #palette:not([hidden])')) return; // Escape closes those first
    leaveMorning('accueil');
  });

  // The Suivi tab: hidden while no application has been sent (CapUI.inSuivi, the set Suivi lists; its route then shows
  // Accueil, below). The palette offers only the tabs shown.
  const anySent = (s) => !!(globalThis.CapUI && s && s.snapshot && Array.isArray(s.snapshot.apps) && s.snapshot.apps.some((a) => CapUI.inSuivi(a)));
  function syncTabs(s) {
    const link = $('#nav [data-route="suivi"]');
    if (!link) return;
    link.closest('li').hidden = !anySent(s);
  }
  // #suivi (typed, bookmarked, the legacy #messages, CapApp.show, leaving the morning screen) shows Accueil once the
  // data has loaded with nothing sent: the address becomes #accueil in place (no history entry, no hashchange). It
  // reads the current state, so #suivi works again as soon as an application is sent. A page opened on #suivi is a
  // deep link: the morning screen is not decided for it. true when it redirected.
  function leaveClosedSuivi() {
    if (currentRoute() !== 'suivi' || !dataState || dataState.status === 'loading' || anySent(dataState)) return false;
    history.replaceState(null, '', '#accueil');
    if (morning.phase === 'wait') morning.phase = 'done';
    return true;
  }

  function onState(s) {
    dataState = s;
    settle(s.prefs);
    applyPrefs(prefs());
    syncTabs(s);
    if (leaveClosedSuivi()) render();
    decideMorning(s);
    if (s.status === 'unavailable' || (s.status !== 'loading' && s.prefs_loaded && s.visit_loaded)) finishBoot();
    try { syncOutlook(s); } catch (e) { console.error('Cap: Outlook sync failed', e); }
    schedule();
  }

  // Any navigation leaves the morning screen (the palette, the back button); before it is decided, it cancels it.
  window.addEventListener('hashchange', () => {
    if (morning.phase === 'open') { leaveMorning(currentRoute()); return; }
    if (morning.phase === 'wait') morning.phase = 'done';
    render();
  });

  // A tab the navigation shows (Suivi is hidden while nothing is sent).
  const tabShown = (route) => { const l = $(`#nav [data-route="${route}"]`); return !!l && !l.closest('[hidden]'); };

  globalThis.CapApp = {
    ROUTES, ACCENTS, currentRoute, render, prefs, setPrefs, tabShown,
    state: () => dataState,
    setContext(partial) { Object.assign(ctx, partial); schedule(); },
    // Goes to a screen; repaints it when it is already shown (so a pending CapUI.intent is consumed).
    show(route) {
      if (!ROUTES.includes(route)) return;
      if (morning.phase === 'open') { leaveMorning(route); return; }
      if (currentRoute() === route) paint(false); else location.hash = route;
    },
    morning: () => morning.phase,
    openApp(num) {
      if (!globalThis.CapUI) return;
      CapUI.intent.openApp = num;
      CapApp.show('offres'); // Offres consumes the intent and opens the sheet
    },
    // Tests that drive CapData themselves set globalThis.CAP_MANUAL_START before load and call connect().
    connect() { if (globalThis.CapData) CapData.start(onState); },
  };
  render();
  if (!globalThis.CAP_MANUAL_START) CapApp.connect();
})();
