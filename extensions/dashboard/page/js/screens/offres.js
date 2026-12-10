/*
 * Offres. Top to bottom:
 *   1. the paste field: « Coller le lien d'une offre » (https only, checked before anything is written), the text of the
 *      posting behind « Ajouter le texte de l'annonce », « Analyser » → an `analyser` request, then CapWake;
 *   2. the links being analysed: snapshot.analyses and the `analyser` requests, matched by URL (never by request id:
 *      an item waiting for its text keeps its first id): « Analyse en cours », « Colle le texte de l'annonce » (a small
 *      sheet sends the text), « Refusée : raison »;
 *   3. the segments À décider / À vérifier / Écartées with their counts (CapUI.rowParts: isKept, verdictOf;
 *      Écartées also holds the closed rows and snapshot.ecartees_triage);
 *   4. À décider: the sort chips (« Meilleure note », « Plus récentes », « Dossier prêt »), « Nouvelles depuis hier »
 *      (first seen in the last 24 h or since the visit stored before this page session), then « Toutes ».
 *      À vérifier: « Garder » / « Écarter »; Écartées: « Remettre », except on a closed row. Each through CapWake.
 * A row opens the offer's sheet: a dialog on a phone, the pane next to the list from 900px (CapFiche.mount / show).
 * Sent and Rejected rows live in Candidatures. Classic script.
 */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucune offre pour l\'instant', 'Les offres apparaîtront ici après la prochaine synchronisation.'];
  const PENDING = { state: 'pending' }; // a request asked from here: its line is CapUI.requestLine(PENDING, woke, ctx.wake)
  const DAY_MS = 86400000;
  const REFUSED_DAYS = 7; // a refused link stays at the top this long
  const CLOSED = new Set(['Discarded', 'SKIP']); // in Écartées, without « Remettre »
  const SEGMENTS = [['decider', 'À décider'], ['verifier', 'À vérifier'], ['ecartees', 'Écartées']];
  const SORTS = [['score', 'Meilleure note'], ['recent', 'Plus récentes'], ['dossier', 'Dossier prêt']];
  const ANALYSE_STATES = new Set(['en_attente', 'en_cours', 'texte_requis', 'refusee', 'faite']);
  const wide = globalThis.matchMedia ? matchMedia('(min-width: 900px)') : { matches: false };
  const { isObj, txt, dossierOf, expectedOf, verdictOf, isKept, isValidated } = CapUI.rowParts;
  const ui = { seg: 'decider', sort: 'score', textOpen: false, busy: false, justSent: false, refocus: null };
  const said = new Map(); // a row acted on here ('n<num>' | 'u<url key>') -> {woke (CapWake's answer, undefined meanwhile), id of its request}
  const asked = new Map(); // url key -> {id, url, at}: analyses asked here, before the listener has them
  let lastState = null;
  let lastCtx = {}; // the screens' context (ctx.wake: CapWake.status())
  const line = (woke) => CapUI.requestLine(PENDING, woke, lastCtx.wake);

  // The key of a posting link, the same on both sides of every comparison here: https only, host without www,
  // path without its trailing slash, query kept, fragment dropped. null for anything else.
  function urlKey(u) {
    const h = CapUI.safeHref(u);
    if (!h) return null;
    const x = new URL(h);
    return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '') || '/'}${x.search}`;
  }
  const str = (v) => (typeof v === 'string' ? v : '');
  const ms = (v) => { const t = Date.parse(str(v)); return Number.isNaN(t) ? null : t; };

  // ---- the rows of the list ----
  // Where a row goes, from the status it will have (pending requests counted) and its verdict: a segment, or null.
  function placeOf(a) {
    const st = expectedOf(a);
    if (CLOSED.has(st)) return { seg: 'ecartees', closed: true };
    if (st !== 'Evaluated') return null; // sent or Rejected: Candidatures
    const v = verdictOf(a);
    if (v === 'a_verifier') return { seg: 'verifier' };
    if (v === 'ecarte') return { seg: 'ecartees' };
    return isKept(a, st) ? { seg: 'decider' } : null; // validated or not: a kept offer is decided here
  }
  function reasonOf(a, place) {
    if (place.closed) return a.offre_fermee === true ? 'Offre fermée' : 'Refusée par toi';
    if (isObj(a.tri) && a.tri.par_candidat === true && place.seg === 'ecartees') return 'Écartée par toi';
    return isObj(a.tri) ? txt(a.tri.raison) : '';
  }
  const DOSSIER_RANK = { pret: 0, a_verifier: 1, a_refaire: 2 };
  const DOSSIER_STATE = { pret: 'dossier prêt', a_verifier: 'dossier à vérifier', a_refaire: 'retouche demandée' };
  // The short state of an À décider row and its rank for « Dossier prêt »: a ready dossier (validated for sending or
  // not) first, then one to check, a retouche, a dossier asked for, none.
  function dossierState(a) {
    const d = dossierOf(a);
    if (d) return { label: isValidated(a) ? 'validée' : DOSSIER_STATE[d.state], rank: DOSSIER_RANK[d.state] };
    const asking = (globalThis.CapData && CapData.pendingOf && CapData.pendingOf(a.num, 'preparer')) || a.prep_requested_at;
    return asking ? { label: 'dossier demandé', rank: 3 } : { label: '', rank: 4 };
  }

  function items(state) {
    const snap = state.snapshot || {};
    const out = [];
    for (const a of Array.isArray(snap.apps) ? snap.apps : []) {
      if (!isObj(a) || !Number.isInteger(a.num)) continue;
      const place = placeOf(a);
      if (!place) continue;
      const co = CapUI.companyLabel(a);
      const role = txt(a.role);
      const score = typeof a.score === 'number' && Number.isFinite(a.score) ? a.score : null;
      const it = { key: `n${a.num}`, num: a.num, seg: place.seg, closed: !!place.closed, score, title: role || co, logo: co };
      if (place.seg === 'decider') {
        const d = dossierState(a);
        const where = [co, txt(a.commune)].filter(Boolean).join(', ');
        it.sub = [role ? where : txt(a.commune), d.label].filter(Boolean).join(' · ');
        it.rank = d.rank;
        it.seen = ms(a.first_seen_at) ?? ms(a.date) ?? 0;
      } else {
        const why = reasonOf(a, place);
        it.sub = [role ? co : '', why].filter(Boolean).join(' · ');
        it.at = place.closed ? str(a.last_change) || str(a.date) : isObj(a.tri) ? str(a.tri.at) : '';
      }
      out.push(it);
    }
    (Array.isArray(snap.ecartees_triage) ? snap.ecartees_triage : []).forEach((e) => {
      if (!isObj(e) || !CapUI.safeHref(e.url)) return;
      const co = txt(e.company) || CapUI.hostOf(e.url) || 'Entreprise non précisée';
      const role = txt(e.role);
      out.push({ key: `u${urlKey(e.url)}`, url: e.url, triage: true, seg: 'ecartees', score: null, title: role || co, logo: co,
        sub: [role ? co : '', txt(e.raison)].filter(Boolean).join(' · '), at: str(e.at) });
    });
    return out;
  }

  const byScore = (x, y) => (y.score ?? -1) - (x.score ?? -1) || (x.num ?? 0) - (y.num ?? 0);
  const SORT_FN = {
    score: byScore,
    recent: (x, y) => y.seen - x.seen || byScore(x, y),
    dossier: (x, y) => x.rank - y.rank || byScore(x, y),
  };
  const byRecent = (x, y) => String(y.at || '').localeCompare(String(x.at || '')) || byScore(x, y);

  // First seen in the last 24 hours, or after the visit stored before this page session.
  function isNew(it, state) {
    if (!it.seen) return false;
    const prev = state.visit_previous && ms(state.visit_previous.at);
    return it.seen >= Date.now() - DAY_MS || (prev != null && it.seen > prev);
  }

  // ---- the links being analysed ----
  // One entry per link (urlKey): the snapshot's item, then the requests in their order (a pending one, or one
  // applied after the snapshot was made, means « en cours »; a refusal counts only for a link with nothing else).
  function analysesOf(state) {
    const snap = state.snapshot || {};
    const map = new Map();
    const list = (Array.isArray(snap.analyses) ? snap.analyses : []).filter((x) => isObj(x) && ANALYSE_STATES.has(x.state))
      .sort((x, y) => str(x.requested_at).localeCompare(str(y.requested_at)));
    for (const x of list) {
      const key = urlKey(x.url);
      if (!key) continue;
      const st = x.state === 'en_attente' || x.state === 'en_cours' ? 'en_cours' : x.state;
      map.set(key, { key, url: x.url, state: st, raison: txt(x.raison), at: str(x.requested_at) });
    }
    const made = ms(snap.generated_at) ?? 0;
    const known = new Set();
    for (const r of state.pending) {
      if (r.type !== 'analyser') continue;
      known.add(r.id);
      const key = urlKey(r.url);
      if (!key) continue;
      const cur = map.get(key);
      if (r.state === 'pending' || (r.state === 'applied' && (!cur || (cur.state !== 'en_cours' && cur.state !== 'faite' && (ms(r.applied_at) ?? 0) > made)))) {
        map.set(key, { key, url: r.url, state: 'en_cours', raison: '', at: str(r.created_at) });
      } else if (r.state === 'rejected' && !cur) {
        const why = str(r.reason).trim();
        map.set(key, { key, url: r.url, state: 'refusee', raison: CapUI.refusal(why), at: str(r.applied_at) || str(r.created_at) });
      }
    }
    for (const [key, x] of asked) { // written here, not delivered yet
      if (known.has(x.id)) { asked.delete(key); continue; }
      map.set(key, { key, url: x.url, state: 'en_cours', raison: '', at: x.at });
    }
    const since = Date.now() - REFUSED_DAYS * DAY_MS;
    const ORDER = { texte_requis: 0, en_cours: 1, refusee: 2 };
    return [...map.values()]
      .filter((x) => x.state !== 'faite' && (x.state !== 'refusee' || (ms(x.at) ?? 0) >= since))
      .sort((x, y) => ORDER[x.state] - ORDER[y.state] || y.at.localeCompare(x.at));
  }

  // ---- markup ----
  const { esc } = CapUI;
  const one = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtScore = (s) => one.format(s); // « 4,0 », as the reports write it
  const scorePill = (s) => (s == null ? '' : CapUI.pillHtml(fmtScore(s), s >= 4 ? 'good' : 'neutral'));
  function group(id, title, rows) {
    if (!rows) return '';
    return `<section class="group" id="${id}">${title ? `<h2 class="group-title">${esc(title)}</h2>` : ''}<ul class="group-list">${rows}</ul></section>`;
  }
  function appRow(it, shown) {
    const label = [it.title, it.sub, it.score == null ? '' : `note ${fmtScore(it.score)} sur 5`].filter(Boolean).join(', ');
    return CapUI.rowHtml({ logo: it.logo, title: it.title, sub: it.sub, pill: scorePill(it.score),
      attrs: { 'data-open': it.num, 'aria-label': label, 'aria-current': shown === it.num ? 'true' : null } });
  }
  // A row with its actions beside it (À vérifier, Écartées): the row itself (a button, or a link for a triage offer),
  // then « Garder » / « Écarter » / « Remettre », or what was said once asked.
  function actRowHtml(it, state, shown) {
    const row = it.triage
      ? CapUI.rowHtml({ logo: it.logo, title: it.title, sub: it.sub, href: it.url, attrs: { 'data-url': it.url } })
      : appRow(it, shown);
    if (it.closed) return row;
    const done = said.has(it.key) ? line(said.get(it.key).woke) : askedSort(it, state) ? line(undefined) : '';
    const btn = (act, label) => `<button type="button" class="btn btn-soft" data-act="${act}">${label}</button>`;
    const acts = done ? `<span class="acts-done" role="status" tabindex="-1">${esc(done)}</span>`
      : it.seg === 'verifier' ? btn('remettre', 'Garder') + btn('ecarter', 'Écarter') : btn(it.triage ? 'remettre_url' : 'remettre', 'Remettre');
    const target = it.triage ? `data-url="${esc(it.url)}"` : `data-num="${esc(it.num)}"`;
    // function replacers: a « $& » in a link must not be read as a replacement pattern
    return row.replace(/^<li>/, () => `<li class="row-acts" ${target} data-key="${esc(it.key)}">`).replace(/<\/li>$/, () => `<div class="acts">${acts}</div></li>`);
  }
  // A sort request already pending for this row (the page's own included).
  function askedSort(it, state) {
    if (it.triage) return state.pending.some((p) => p.type === 'remettre_url' && p.state === 'pending' && urlKey(p.url) === urlKey(it.url));
    return !!(globalThis.CapData && CapData.pendingOf && (CapData.pendingOf(it.num, 'remettre') || CapData.pendingOf(it.num, 'ecarter')));
  }
  // A link as a title: its host and path (« jobs.exemple.test/offre/12 »), cut with an ellipsis when long.
  function linkTitle(u) {
    const h = CapUI.safeHref(u);
    if (!h) return 'Lien';
    const x = new URL(h);
    let path = x.pathname.replace(/\/+$/, '');
    try { path = decodeURI(path); } catch { /* keep it encoded */ }
    return x.hostname.replace(/^www\./, '') + path;
  }
  function analyseRow(x) {
    const host = CapUI.hostOf(x.url) || 'Lien';
    const title = linkTitle(x.url);
    const attrs = { 'data-state': x.state, 'data-url': x.url };
    if (x.state === 'texte_requis') {
      return CapUI.rowHtml({ logo: host, title, sub: 'Colle le texte de l\'annonce', pill: CapUI.pillHtml('À compléter', 'warn'), attrs: { ...attrs, 'data-texte': x.key } });
    }
    const sub = x.state === 'refusee' ? `Refusée : ${x.raison || 'raison non précisée'}` : 'Analyse en cours';
    return CapUI.rowHtml({ logo: host, title, sub, href: x.url, attrs });
  }

  const PASTE = `<form class="paste" id="paste" novalidate>
      <label class="group-title paste-label" for="paste-url">Coller le lien d'une offre</label>
      <div class="paste-box">
        <div class="paste-row"><input id="paste-url" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://">
          <button type="submit" class="btn btn-acc" id="paste-go">Analyser</button></div>
        <button type="button" class="paste-more" id="paste-more" aria-expanded="false" aria-controls="paste-text-box">Ajouter le texte de l'annonce</button>
        <div class="paste-text" id="paste-text-box" hidden><label class="sr-only" for="paste-text">Texte de l'annonce</label>
          <textarea id="paste-text" rows="6" maxlength="20000" placeholder="Colle ici le texte de l'annonce"></textarea></div>
      </div>
      <p class="paste-msg" id="paste-msg" role="status" aria-live="polite"></p></form>`;

  function listHtml(state, all, analyses) {
    const counts = Object.fromEntries(SEGMENTS.map(([k]) => [k, all.filter((it) => it.seg === k).length]));
    const shown = globalThis.CapFiche && CapFiche.shown ? CapFiche.shown() : null;
    const segs = CapUI.segHtml('offres-seg', SEGMENTS.map(([id, label]) => ({ id, label, count: counts[id] })), ui.seg, 'Offres');
    const rows = all.filter((it) => it.seg === ui.seg);
    let body;
    if (ui.seg === 'decider') {
      const sorted = rows.sort(SORT_FN[ui.sort]);
      const fresh = sorted.filter((it) => isNew(it, state));
      const rest = sorted.filter((it) => !isNew(it, state));
      const chips = CapUI.chipsHtml('offres-sort', SORTS.map(([id, label]) => ({ id, label })), ui.sort, 'Trier');
      body = rows.length ? chips + group('offres-new', fresh.length ? 'Nouvelles depuis hier' : '', fresh.map((it) => appRow(it, shown)).join(''))
        + group('offres-all', fresh.length ? 'Toutes' : '', rest.map((it) => appRow(it, shown)).join('')) : '';
    } else {
      const sorted = rows.sort(ui.seg === 'verifier' ? byScore : byRecent);
      body = group(`offres-${ui.seg}`, '', sorted.map((it) => actRowHtml(it, state, shown)).join(''));
    }
    const none = { decider: 'Aucune offre à décider.', verifier: 'Aucune offre à vérifier.', ecartees: 'Aucune offre écartée.' }[ui.seg];
    return `${group('offres-analyses', '', analyses.map(analyseRow).join(''))}${segs}${body || `<p class="empty-inline">${none}</p>`}`;
  }

  // ---- render ----
  const SKELETON = `<div class="offres-split" id="offres-split"><div class="offres-main" id="offres-main">${PASTE}<div class="offres-list" id="offres-list"></div></div>
    <aside class="offres-pane" id="offres-pane" aria-label="Fiche de l'offre"></aside></div>`;
  // The paste field shows whenever a request can be written: a snapshot, or an empty db (no snapshot yet). Loading,
  // unavailable and a cut-short sync keep the shared gate.
  function render(root, state, ctx) {
    lastState = state;
    if (ctx && typeof ctx === 'object') lastCtx = ctx; // a repaint from here (a segment, a chip) keeps the last one
    const blank = !!state && state.status === 'empty' && !state.snapshot;
    if (!blank && !CapUI.gate(root, state, EMPTY)) return;
    if (!root.querySelector('#offres-split')) {
      root.innerHTML = SKELETON;
      root.dataset.view = 'offres';
      root.dataset.sig = '';
    }
    // every paint: another screen may have taken the pane since (mount is idempotent for the same element)
    if (globalThis.CapFiche && CapFiche.mount) CapFiche.mount(root.querySelector('#offres-pane'));
    forgetRefused(state);
    const all = items(state);
    const analyses = analysesOf(state);
    const shown = globalThis.CapFiche && CapFiche.shown ? CapFiche.shown() : null;
    const list = root.querySelector('#offres-list');
    const sig = JSON.stringify([state.snapshot && state.snapshot.generation, state.pending.map((p) => p.id + p.state), ui.seg, ui.sort, shown,
      [...said].map(([k, v]) => [k, v.woke]), [...asked.keys()], state.visit_previous && state.visit_previous.at, blank, lastCtx.wake]);
    const again = focusToken(list); // CapUI.rebuild restores focus by id only: rows and their actions have none
    const built = CapUI.rebuild(list, 'offres-list', sig, () => {
      list.innerHTML = blank && !all.length && !analyses.length ? CapUI.emptyBlock(...EMPTY) : listHtml(state, all, analyses);
    });
    if (built) restoreFocus(list, ui.refocus || again);
    bind(root);
  }

  // The element that has the focus in the list, as a selector that finds its twin after a rebuild: an action (or what
  // replaced it) by its row's key, a row by its number or its link, a segment or a chip by its id.
  const sel = (attr, v) => `[${attr}="${CSS.escape(String(v))}"]`;
  function focusToken(list) {
    const a = document.activeElement;
    if (!a || !list.contains(a)) return null;
    const li = a.closest('li.row-acts');
    if (li && a.closest('.acts')) return `li.row-acts${sel('data-key', li.dataset.key)} .acts > *`;
    if (a.dataset.open) return `.row${sel('data-open', a.dataset.open)}`;
    if (a.dataset.url) return `.row${sel('data-url', a.dataset.url)}`;
    if (a.dataset.seg) return `[data-seg]${sel('data-id', a.dataset.id)}`;
    if (a.dataset.chips) return `[data-chips]${sel('data-id', a.dataset.id)}`;
    return null;
  }
  // Puts the focus back on `selector` when the rebuild left it nowhere (on <body>, or on a node no longer there).
  function restoreFocus(list, selector) {
    ui.refocus = null;
    if (!selector) return;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    const el = list.querySelector(selector);
    if (el) el.focus();
  }
  // An action whose request came back refused: its row shows its buttons again (CapUI.rowParts' badge says why elsewhere).
  function forgetRefused(state) {
    for (const [k, v] of said) {
      if (v.id && state.pending.some((p) => p.id === v.id && p.state === 'rejected')) said.delete(k);
    }
  }
  const repaint = () => { if (globalThis.CapApp) CapApp.setContext({}); };

  // ---- the paste field ----
  function knownKeys(state) {
    const keys = new Set();
    const apps = state.snapshot && Array.isArray(state.snapshot.apps) ? state.snapshot.apps : [];
    for (const a of apps) {
      if (!isObj(a)) continue;
      for (const u of [a.url, ...(Array.isArray(a.sources) ? a.sources.map((s) => isObj(s) && s.url) : [])]) { const k = urlKey(u); if (k) keys.add(k); }
    }
    return keys;
  }
  function say(root, text, error) {
    const m = root.querySelector('#paste-msg');
    if (!m) return;
    m.textContent = text;
    m.classList.toggle('is-error', !!error);
  }
  function setTextOpen(root, open) {
    ui.textOpen = open;
    const b = root.querySelector('#paste-more'), box = root.querySelector('#paste-text-box');
    if (b) b.setAttribute('aria-expanded', String(open));
    if (box) box.hidden = !open;
  }
  async function paste(root) {
    if (ui.busy || !lastState) return;
    const field = root.querySelector('#paste-url'), area = root.querySelector('#paste-text'), go = root.querySelector('#paste-go');
    const url = field.value.trim();
    const key = /^https:\/\//i.test(url) ? urlKey(url) : null;
    if (!url && ui.justSent) return; // a second tap right after a send: the field was just emptied
    if (!url) { say(root, 'Colle d\'abord le lien de l\'offre.', true); field.focus(); return; }
    if (!key) { say(root, 'Le lien doit commencer par https://', true); field.focus(); return; }
    if (knownKeys(lastState).has(key)) { say(root, 'Cette offre est déjà dans ta liste.', true); return; }
    if (analysesOf(lastState).some((x) => x.key === key && x.state === 'en_cours')) { say(root, 'Analyse déjà en cours.', true); return; }
    const text = ui.textOpen && area.value.trim() ? area.value : undefined;
    ui.busy = true;
    go.disabled = true;
    say(root, '', false);
    const req = CapData.requestAnalyse(url, text);
    const wake = globalThis.CapWake ? CapWake.after(req, go) : null;
    try {
      const { id } = await req;
      asked.set(key, { id, url, at: new Date().toISOString() });
      ui.justSent = true;
      field.value = '';
      area.value = '';
      setTextOpen(root, false);
      say(root, line(undefined), false);
      repaint();
      const w = wake ? await wake : null;
      say(root, line(!!(w && w.woke)), false);
    } catch (e) {
      say(root, (e && e.message) || 'La demande n\'a pas pu être enregistrée.', true);
    } finally {
      ui.busy = false;
      if (go.isConnected) go.disabled = false;
    }
  }

  // « Colle le texte de l'annonce »: a small sheet with the text, which completes the `analyser` request of that link.
  function openTexte(x) {
    const host = CapUI.hostOf(x.url) || '';
    const dlg = CapUI.dialog({ id: 'texte-sheet', title: 'Colle le texte de l\'annonce', html: `<form class="texte-form" id="texte-form" novalidate>
        <p class="muted small texte-host">${esc(host)}${x.raison ? ` · ${esc(x.raison)}` : ''}</p>
        <label class="sr-only" for="texte-text">Texte de l'annonce</label>
        <textarea id="texte-text" rows="10" maxlength="20000" placeholder="Colle ici le texte de l'annonce"></textarea>
        <p class="req-err" id="texte-err" role="alert" hidden></p>
        <div class="req-row"><button type="submit" class="btn btn-acc" id="texte-send">Analyser</button></div></form>` });
    const form = dlg.el.querySelector('#texte-form');
    const area = form.querySelector('#texte-text'), send = form.querySelector('#texte-send'), err = form.querySelector('#texte-err');
    const fail = (m) => { err.textContent = m; err.hidden = !m; };
    area.focus();
    let busy = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!area.value.trim()) { fail('Colle le texte de l\'annonce.'); area.focus(); return; }
      busy = true;
      send.disabled = true;
      fail('');
      const req = CapData.requestAnalyse(x.url, area.value);
      const wake = globalThis.CapWake ? CapWake.after(req, send) : null;
      try {
        const { id } = await req;
        asked.set(x.key, { id, url: x.url, at: new Date().toISOString() });
        dlg.close();
        // the row it came from becomes « Analyse en cours » (same link): the focus goes there, now or after the rebuild
        const row = `.row${sel('data-url', x.url)}`;
        const list = document.querySelector('#offres-list');
        const a = document.activeElement;
        if (list && (!a || a === document.body || !a.isConnected)) { const el = list.querySelector(row); if (el) el.focus(); }
        ui.refocus = row;
        repaint();
        const w = wake ? await wake : null;
        CapUI.toast(line(!!(w && w.woke)));
      } catch (ex) {
        busy = false;
        if (send.isConnected) send.disabled = false;
        fail((ex && ex.message) || 'La demande n\'a pas pu être enregistrée.');
      }
    });
  }

  // « Garder » / « Écarter » / « Remettre »: one request, its buttons disabled meanwhile, then its state line
  // (CapUI.requestLine: « Demandé », then « Envoyée à Claude » or « Ce sera fait à la routine de demain matin »).
  async function act(root, btn) {
    const li = btn.closest('li.row-acts');
    if (!li || li.dataset.busy || !lastState) return;
    li.dataset.busy = '1';
    const key = li.dataset.key;
    const buttons = li.querySelectorAll('.acts button');
    buttons.forEach((b) => { b.disabled = true; });
    const kind = btn.dataset.act;
    const num = Number(li.dataset.num);
    const req = kind === 'remettre_url' ? CapData.requestRemettreUrl(li.dataset.url) : kind === 'ecarter' ? CapData.requestEcarter(num) : CapData.requestRemettre(num);
    const wake = globalThis.CapWake ? CapWake.after(req, btn) : null;
    const here = `li.row-acts${sel('data-key', key)} .acts > *`;
    ui.refocus = here; // a rebuild while the buttons are disabled must not drop the focus
    let id = null;
    const showDone = (woke) => {
      said.set(key, { woke, id });
      const text = line(woke);
      const cur = [...root.querySelectorAll('li.row-acts')].find((x) => x.dataset.key === key);
      const acts = cur && cur.querySelector('.acts');
      if (!acts) return;
      const hadFocus = acts.contains(document.activeElement) || document.activeElement === document.body;
      acts.innerHTML = `<span class="acts-done" role="status" tabindex="-1">${esc(text)}</span>`;
      if (hadFocus) acts.firstChild.focus();
    };
    try { ({ id } = await req); } catch (e) {
      ui.refocus = null;
      delete li.dataset.busy;
      buttons.forEach((b) => { b.disabled = false; });
      CapUI.toast((e && e.message) || 'La demande n\'a pas pu être enregistrée.', 'error');
      return;
    }
    showDone(undefined);
    const w = wake ? await wake : null;
    showDone(!!(w && w.woke));
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.acts')) ui.refocus = here;
    repaint();
  }

  function openRow(root, num) {
    if (!Number.isInteger(num) || !globalThis.CapFiche) return;
    if (wide.matches && CapFiche.show && root.querySelector('#offres-pane') && CapFiche.show(num)) {
      for (const r of root.querySelectorAll('#offres-list [data-open]')) {
        if (Number(r.dataset.open) === num) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
      }
      return;
    }
    CapFiche.open(num);
  }

  function bind(root) {
    if (root.__capOffres) return;
    root.__capOffres = true;
    root.addEventListener('submit', (e) => { if (e.target.id === 'paste') { e.preventDefault(); paste(root); } });
    root.addEventListener('input', (e) => { if (e.target.id === 'paste-url') ui.justSent = false; });
    root.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('#paste-more')) { setTextOpen(root, !ui.textOpen); if (ui.textOpen) root.querySelector('#paste-text').focus(); return; }
      const s = t.closest('[data-seg=offres-seg]');
      if (s) { ui.seg = s.dataset.id; refocus(root, `[data-seg=offres-seg][data-id=${ui.seg}]`); return; }
      const c = t.closest('[data-chips=offres-sort]');
      if (c) { ui.sort = c.dataset.id; refocus(root, `[data-chips=offres-sort][data-id=${ui.sort}]`); return; }
      const a = t.closest('.acts button[data-act]');
      if (a) { act(root, a); return; }
      const tx = t.closest('[data-texte]');
      if (tx && lastState) { const x = analysesOf(lastState).find((y) => y.key === tx.dataset.texte); if (x) openTexte(x); return; }
      const row = t.closest('#offres-list [data-open]');
      if (row) openRow(root, parseInt(row.dataset.open, 10));
    });
  }
  // A segment or a chip rebuilds the list: the pressed button keeps the focus.
  function refocus(root, sel) {
    if (lastState) render(root, lastState);
    const b = root.querySelector(sel);
    if (b) b.focus();
  }
  // Crossing 900px: the pane shows or hides (CSS); the rows' « shown » mark follows.
  if (typeof wide.addEventListener === 'function') wide.addEventListener('change', repaint);

  Screens.offres = { render(root, state, ctx) { render(root, state, ctx); } };
})();
