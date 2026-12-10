/*
 * Candidatures. Top to bottom:
 *   1. four figures: « envoyées » (Applied and after, Rejected included), « entretien(s) », « refus », « à relancer »
 *      (snapshot.followups_due);
 *   2. « À relancer »: a sent row whose follow-up is due, « Envoyée le … » and its age in days, « Relancer » → the text
 *      with « Copier » and « J'ai relancé » (a `relance` request through CapWake);
 *   3. « En cours »: Applied, Responded, Assessment, Interview, Offer, newest first, with a status pill;
 *   4. « Terminées »: Rejected, Discarded, Hired, folded.
 * A row opens the application's sheet: a dialog on a phone (CapApp.openApp), the pane next to the list from 900px
 * (CapFiche.mount / show). The status of a row counts the requests still pending (CapUI.rowParts.expectedOf). Classic script.
 */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucune candidature pour l\'instant', 'Les candidatures envoyées apparaîtront ici.'];
  const SENT = 'Envoyée à Claude';
  const LATER = 'Ce sera fait à la routine de demain matin';
  const ASKED = 'Demandé';
  const ACTIVE = new Set(['Applied', 'Responded', 'Assessment', 'Interview', 'Offer']);
  const DONE = new Set(['Rejected', 'Discarded', 'Hired']);
  const SENT_STATUSES = new Set(['Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected']);
  const RELANCE = new Set(['Applied', 'Responded', 'Assessment', 'Interview']);
  const wide = globalThis.matchMedia ? matchMedia('(min-width: 900px)') : { matches: false };
  const { esc } = CapUI;
  const { isObj, txt, expectedOf } = CapUI.rowParts;
  const ui = { open: new Set(), doneOpen: false, refocus: null }; // open: the rows whose follow-up text is shown
  const said = new Map(); // num -> {text (ASKED, then SENT or LATER), id}: a relance asked from here
  let lastState = null;

  const day = (a) => (CapUI.isoDay(a.applied_on) ? a.applied_on : null);
  const sentLine = (a, withAge = false) => {
    const d = day(a);
    if (!d) return '';
    const age = CapUI.daysBetween(d, CapUI.today());
    return `Envoyée le ${CapUI.fmtDay(d)}${withAge && age >= 1 ? `, il y a ${CapUI.plural(age, 'jour', 'jours')}` : ''}`;
  };
  const newest = (x, y) => String(y.applied_on || '').localeCompare(String(x.applied_on || '')) || y.num - x.num;

  // The rows, from the snapshot: { relancer, encours, terminees, counts }.
  function model(state) {
    const snap = state.snapshot || {};
    const due = new Map();
    for (const f of Array.isArray(snap.followups_due) ? snap.followups_due : []) if (isObj(f) && Number.isInteger(f.num)) due.set(f.num, f);
    const m = { relancer: [], encours: [], terminees: [], envoyees: 0, entretiens: 0, refus: 0 };
    for (const a of Array.isArray(snap.apps) ? snap.apps : []) {
      if (!isObj(a) || !Number.isInteger(a.num)) continue;
      const st = expectedOf(a);
      if (SENT_STATUSES.has(st)) m.envoyees++;
      if (st === 'Interview') m.entretiens++;
      if (st === 'Rejected') m.refus++;
      const row = { a, st };
      if (due.has(a.num) && RELANCE.has(st)) m.relancer.push({ ...row, f: due.get(a.num) });
      else if (ACTIVE.has(st)) m.encours.push(row);
      else if (DONE.has(st)) m.terminees.push(row);
    }
    m.relancer.sort((x, y) => String(x.f.due || '').localeCompare(String(y.f.due || '')) || x.a.num - y.a.num);
    m.encours.sort((x, y) => newest(x.a, y.a));
    m.terminees.sort((x, y) => String(y.a.last_change || y.a.applied_on || '').localeCompare(String(x.a.last_change || x.a.applied_on || '')) || y.a.num - x.a.num);
    m.due = m.relancer.length;
    return m;
  }

  // ---- markup ----
  function figuresHtml(m) {
    const fig = (n, one, many, cls = '') => `<div class="fig${cls}"><span class="fig-n">${esc(CapUI.fmtNum(n))}</span> <span class="fig-l">${n > 1 ? many : one}</span></div>`;
    return `<div class="figs figs-4" id="cand-figures" role="group" aria-label="En chiffres">${fig(m.envoyees, 'envoyée', 'envoyées')}${fig(m.entretiens, 'entretien', 'entretiens')}`
      + `${fig(m.refus, 'refus', 'refus')}${fig(m.due, 'à relancer', 'à relancer', m.due ? ' fig-warn' : '')}</div>`;
  }
  const statusPill = (s) => { const t = CapUI.tone(s); return CapUI.pillHtml(CapUI.statusLabel(s), t === 'good' || t === 'acc' ? t : 'neutral'); };
  function row(a, sub, pill, shown) {
    const co = CapUI.companyLabel(a);
    const label = [co, txt(a.role), sub, pill ? CapUI.statusLabel(pill) : ''].filter(Boolean).join(', ');
    return CapUI.rowHtml({ logo: co, title: co, sub, pill: pill ? statusPill(pill) : '',
      attrs: { 'data-open': a.num, 'aria-label': label, 'aria-current': shown === a.num ? 'true' : null } });
  }
  const group = (id, title, rows) => (rows ? `<section class="group" id="${id}">${title ? `<h2 class="group-title">${esc(title)}</h2>` : ''}<ul class="group-list">${rows}</ul></section>` : '');

  const btn = (act, label, cls = 'btn-acc') => `<button type="button" class="btn ${cls}" data-act="${act}">${esc(label)}</button>`;
  // A row with a follow-up due: the row, « Relancer » (or what was said once asked), and the text when opened.
  function relanceRow(it, state, shown) {
    const a = it.a;
    const line = row(a, sentLine(a, true), null, shown);
    const done = (said.get(a.num) || {}).text || (globalThis.CapData && CapData.pendingOf && CapData.pendingOf(a.num, 'relance') ? ASKED : '');
    const open = !done && ui.open.has(a.num);
    const acts = done ? `<span class="acts-done" role="status" tabindex="-1">${esc(done)}</span>`
      : `<button type="button" class="btn btn-soft" data-act="relance" aria-expanded="${open}" aria-controls="relance-${a.num}">Relancer</button>`;
    const text = CapUI.plainText(typeof it.f.text === 'string' ? it.f.text : '');
    const box = open ? `<div class="relance-box" id="relance-${a.num}">${text ? `<p class="fiche-text relance-text">${esc(text)}</p>` : ''}`
      + `<div class="fiche-btns">${text ? btn('relance-copy', 'Copier', 'btn-soft') : ''}${btn('relanced', 'J\'ai relancé')}</div></div>` : '';
    // function replacers: a « $& » in a name must not be read as a replacement pattern
    return line.replace(/^<li>/, () => `<li class="row-acts${open ? ' has-box' : ''}" data-num="${esc(a.num)}">`)
      .replace(/<\/li>$/, () => `<div class="acts">${acts}</div>${box}</li>`);
  }
  function listHtml(state) {
    const m = model(state);
    const shown = globalThis.CapFiche && CapFiche.shown ? CapFiche.shown() : null;
    const rows = (list, f) => list.map(f).join('');
    const done = m.terminees.length
      ? `<details class="group cand-done" id="cand-terminees"${ui.doneOpen ? ' open' : ''}><summary>Terminées <span class="seg-n">${esc(CapUI.fmtNum(m.terminees.length))}</span></summary>`
        + `<ul class="group-list">${rows(m.terminees, (it) => row(it.a, sentLine(it.a), it.st, shown))}</ul></details>` : '';
    return figuresHtml(m)
      + group('cand-relancer', 'À relancer', rows(m.relancer, (it) => relanceRow(it, state, shown)))
      + group('cand-encours', 'En cours', rows(m.encours, (it) => row(it.a, sentLine(it.a), it.st, shown)))
      + done;
  }

  // ---- render ----
  const SKELETON = `<div class="cand-split" id="cand-split"><div class="cand-main" id="cand-main"><div class="cand-list" id="cand-list"></div></div>
    <aside class="cand-pane" id="cand-pane" aria-label="Fiche de la candidature"></aside></div>`;
  function render(root, state) {
    lastState = state;
    if (!CapUI.gate(root, state, EMPTY)) return;
    const m = model(state);
    if (!m.relancer.length && !m.encours.length && !m.terminees.length) { // nothing sent: the same empty state as no data
      CapUI.rebuild(root, 'candidatures-empty', '', () => { root.innerHTML = CapUI.emptyBlock(...EMPTY); });
      return;
    }
    if (!root.querySelector('#cand-split')) {
      root.innerHTML = SKELETON;
      root.dataset.view = 'candidatures';
      root.dataset.sig = '';
    }
    // every paint: another screen may have taken the pane since (mount is idempotent for the same element)
    if (globalThis.CapFiche && CapFiche.mount) CapFiche.mount(root.querySelector('#cand-pane'), 'Choisis une candidature dans la liste.');
    const list = root.querySelector('#cand-list');
    const shown = globalThis.CapFiche && CapFiche.shown ? CapFiche.shown() : null;
    const sig = JSON.stringify([state.snapshot && state.snapshot.generation, state.pending.map((p) => p.id + p.state), [...ui.open], ui.doneOpen, shown,
      [...said].map(([k, v]) => [k, v.text])]);
    const again = focusToken(list); // CapUI.rebuild restores focus by id only: rows and their actions have none
    const built = CapUI.rebuild(list, 'candidatures-list', sig, () => { list.innerHTML = listHtml(state); });
    if (built) restoreFocus(list, ui.refocus || again);
    bind(root);
  }

  const sel = (attr, v) => `[${attr}="${CSS.escape(String(v))}"]`;
  // The focused element as a selector that finds its twin after a rebuild: an action by its row, a row by its number.
  function focusToken(list) {
    const a = document.activeElement;
    if (!a || !list.contains(a)) return null;
    const li = a.closest('li.row-acts');
    if (li && a.closest('.acts')) return `li.row-acts${sel('data-num', li.dataset.num)} .acts > *`;
    if (li && a.dataset.act) return `li.row-acts${sel('data-num', li.dataset.num)} ${sel('data-act', a.dataset.act)}`;
    if (a.dataset.open) return `.row${sel('data-open', a.dataset.open)}`;
    if (a.tagName === 'SUMMARY') return 'summary';
    return null;
  }
  function restoreFocus(list, selector) {
    ui.refocus = null;
    if (!selector) return;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    const el = list.querySelector(selector);
    if (el) el.focus();
  }
  const repaint = () => { if (globalThis.CapApp) CapApp.setContext({}); };

  // ---- the follow-up flow ----
  async function copy(li, b) {
    const p = li.querySelector('.relance-text');
    if (!p) return;
    if (await CapUI.copyText(p.textContent, p)) CapUI.toast('Copié');
    else CapUI.toast(CapUI.COPY_FAILED, 'error');
  }
  async function relanced(root, li, b) {
    if (li.dataset.busy || !lastState) return;
    li.dataset.busy = '1';
    const num = Number(li.dataset.num);
    const buttons = li.querySelectorAll('.relance-box button');
    buttons.forEach((x) => { x.disabled = true; });
    const req = CapData.requestRelance(num);
    const wake = globalThis.CapWake ? CapWake.after(req, b) : null;
    const here = `li.row-acts${sel('data-num', num)} .acts > *`;
    ui.refocus = here;
    let id = null;
    try { ({ id } = await req); } catch (e) {
      ui.refocus = null;
      delete li.dataset.busy;
      buttons.forEach((x) => { x.disabled = false; });
      CapUI.toast((e && e.message) || 'La demande n\'a pas pu être enregistrée.', 'error');
      return;
    }
    ui.open.delete(num);
    said.set(num, { text: ASKED, id });
    repaint();
    const w = wake ? await wake : null;
    said.set(num, { text: w && w.woke ? SENT : LATER, id });
    ui.refocus = here;
    repaint();
  }

  function openRow(root, num) {
    if (!Number.isInteger(num)) return;
    if (wide.matches && globalThis.CapFiche && CapFiche.show && root.querySelector('#cand-pane') && CapFiche.show(num)) {
      for (const r of root.querySelectorAll('#cand-list [data-open]')) {
        if (Number(r.dataset.open) === num) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
      }
      return;
    }
    if (globalThis.CapApp) CapApp.openApp(num);
  }

  function bind(root) {
    if (root.__capCand) return;
    root.__capCand = true;
    root.addEventListener('click', (e) => {
      const t = e.target;
      const b = t.closest('button[data-act]');
      const li = b && b.closest('li.row-acts');
      if (b && li) {
        const num = Number(li.dataset.num);
        if (b.dataset.act === 'relance') {
          if (ui.open.has(num)) ui.open.delete(num); else ui.open.add(num);
          ui.refocus = ui.open.has(num) ? `li.row-acts${sel('data-num', num)} .relance-box button` : `li.row-acts${sel('data-num', num)} ${sel('data-act', 'relance')}`;
          if (lastState) render(root, lastState);
        } else if (b.dataset.act === 'relance-copy') copy(li, b);
        else if (b.dataset.act === 'relanced') relanced(root, li, b);
        return;
      }
      const row = t.closest('#cand-list [data-open]');
      if (row) openRow(root, parseInt(row.dataset.open, 10));
    });
    root.addEventListener('toggle', (e) => { if (e.target.id === 'cand-terminees') ui.doneOpen = e.target.open; }, true);
  }
  if (typeof wide.addEventListener === 'function') wide.addEventListener('change', repaint);

  Screens.candidatures = { render(root, state) { render(root, state); } };
})();
