/*
 * Offres: one list of every application and every offer still to evaluate, filtered by chip (À décider / Prêtes /
 * Envoyées / Closes / À évaluer), sorted by score or date, text filter (also set from the palette), report summary panel.
 * A row opens the sheet (CapFiche).
 */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucune offre pour l\'instant', 'Lancez un scan dans career-ops pour en trouver de nouvelles : elles apparaîtront ici, triées par note.'];
  const ui = { q: '', chip: null, sort: 'score' };
  const CHIPS = [['decider', 'À décider'], ['pretes', 'Prêtes'], ['envoyees', 'Envoyées'], ['closes', 'Closes'], ['evaluer', 'À évaluer']];
  const CLOSED = new Set(['Rejected', 'Discarded', 'SKIP']);

  // Which chip a row belongs to: closed statuses, sent ones (Speculative and the follow-up), an Evaluated row with a
  // prepared dossier (ready, to check or to redo) or without one.
  function bucketOf(a) {
    if (CLOSED.has(a.status)) return 'closes';
    if (a.status !== 'Evaluated') return 'envoyees';
    return CapUI.rowParts.dossierOf(a) ? 'pretes' : 'decider';
  }

  function items(snap) {
    const reports = new Map((snap.reports || []).filter((r) => r && Number.isInteger(r.num)).map((r) => [r.num, r]));
    const todo = (snap.offers || []).map((o, i) => ({
      key: `o${i}`, bucket: 'evaluer', company: o.company || CapUI.hostOf(o.url) || 'Entreprise non précisée',
      role: o.role || 'Poste non précisé', url: o.url, score: null, report: null, app: null, date: null,
    }));
    const apps = (snap.apps || []).map((a) => ({
      key: `a${a.num}`, bucket: bucketOf(a), num: a.num, app: a,
      company: CapUI.companyLabel(a),
      role: a.role, url: a.url, score: typeof a.score === 'number' ? a.score : null, report: reports.get(a.report_num) || null, date: a.date,
    }));
    return [...apps, ...todo];
  }

  const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1);
  const byDate = (a, b) => (CapUI.isoDay(b.date) ? b.date : '').localeCompare(CapUI.isoDay(a.date) ? a.date : '') || byScore(a, b);
  const defaultChip = (counts) => (counts.pretes ? 'pretes' : 'decider');

  function card(it, i, state) {
    const { esc } = CapUI;
    const P = CapUI.rowParts;
    const href = CapUI.safeHref(it.url);
    const host = CapUI.hostOf(it.url);
    const score = it.score != null ? `<span class="score-num">${esc(CapUI.fmtNum(it.score))}</span><span class="score-max">/5</span>` : '<span class="score-none">à évaluer</span>';
    const hay = CapUI.fold([it.company, it.role, host].join(' '));
    let badges = '';
    if (it.app) {
      const a = it.app;
      const d = P.dossierOf ? P.dossierOf(a) : null;
      const pend = P.pendingFor ? P.pendingFor(state, a.num) : [];
      badges = `${P.cvMark ? P.cvMark(a) : ''}${d && P.dossierBadge ? P.dossierBadge(d, a) : ''}${!d && a.prep_requested_at && a.status === 'Evaluated' ? '<span class="badge badge-pending">Dossier demandé</span>' : ''}${CapUI.ageBadge(a)}${P.pendingHtml ? P.pendingHtml(pend) : ''}`;
    }
    const open = it.app ? `<button type="button" class="row-open">${esc(it.company)}</button>` : esc(it.company);
    return `<li class="card glass offer rise" style="--i:${Math.min(i, 8)}" ${it.app ? `data-num="${esc(it.num)}" ` : ''}data-hay="${esc(hay)}">
      <div class="score${it.score != null && it.score >= 4 ? ' is-high' : ''}">${score}</div>
      <div class="offer-main"><p class="offer-co">${open}</p><p class="offer-role">${esc(it.role)}</p>
        <div class="offer-badges">${badges}</div>
        <p class="offer-meta">${host ? esc(host) : 'Lien indisponible'}${it.date ? ` · évaluée le ${esc(CapUI.fmtDay(it.date))}` : ''}</p></div>
      <div class="offer-actions">
        ${href ? `<a class="btn btn-soft" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Voir l'offre</span></a>` : ''}
        ${it.report ? `<button type="button" class="btn btn-soft" data-report="${esc(it.report.num)}">${CapUI.ICON.doc}<span>Rapport</span></button>` : ''}
      </div></li>`;
  }

  function applyFilter(root) {
    const q = CapUI.fold(ui.q.trim());
    let shown = 0;
    for (const li of root.querySelectorAll('.offer')) {
      const ok = !q || li.dataset.hay.includes(q);
      li.hidden = !ok;
      if (ok) shown++;
    }
    const c = root.querySelector('#offer-count');
    if (c) c.textContent = CapUI.plural(shown, 'offre', 'offres');
    const none = root.querySelector('#offer-none');
    if (none) none.hidden = shown > 0;
  }

  // Report summary panel (shared with Candidatures through CapUI.reportHtml).
  function reportHtml(r) {
    const { esc } = CapUI;
    const list = (arr, cls, icon) => (arr || []).map(CapUI.cleanBullet).filter(Boolean).map((s) => `<li class="${cls}">${icon}<span>${esc(s)}</span></li>`).join('');
    const href = CapUI.safeHref(r.url);
    return `<dl class="facts">
        <div><dt>Note</dt><dd>${r.score != null ? `${esc(CapUI.fmtNum(r.score))}/5` : '—'}</dd></div>
        <div><dt>Archétype</dt><dd>${esc(r.archetype || '—')}</dd></div>
        <div><dt>Légitimité</dt><dd>${esc(r.legitimacy || '—')}</dd></div></dl>
      <h3 class="sub-title">Points forts</h3><ul class="bullets">${list(r.strengths, 'good', CapUI.ICON.check) || '<li class="muted">Non renseignés</li>'}</ul>
      <h3 class="sub-title">Lacunes</h3><ul class="bullets">${list(r.gaps, 'gap', CapUI.ICON.gap) || '<li class="muted">Non renseignées</li>'}</ul>
      <p class="muted small">Résumé du rapport n° ${esc(r.num)} ; le rapport complet reste dans career-ops.</p>
      ${href ? `<p><a class="btn btn-soft" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Voir l'offre</span></a></p>` : ''}`;
  }
  CapUI.reportHtml = reportHtml;

  function openReport(snap, num) {
    const r = (snap.reports || []).find((x) => x && x.num === num);
    if (!r) return;
    const app = (snap.apps || []).find((a) => a.report_num === num);
    CapUI.dialog({ id: 'report-panel', title: app ? `Rapport · ${app.company}` : `Rapport n° ${num}`, html: reportHtml(r) });
  }

  let lastSnap = null;
  let lastState = null;
  function render(root, state) {
    if (globalThis.CapFiche) CapFiche.refresh(state);
    if (!CapUI.gate(root, state, EMPTY)) return;
    const snap = state.snapshot;
    lastSnap = snap;
    lastState = state;
    const list = items(snap);
    const counts = Object.fromEntries(CHIPS.map(([k]) => [k, list.filter((it) => it.bucket === k).length]));
    if (CapUI.intent.offerQuery != null) { // from the ⌘K palette: show that offer, on the chip that holds it
      ui.q = String(CapUI.intent.offerQuery);
      delete CapUI.intent.offerQuery;
      const q = CapUI.fold(ui.q.trim());
      const hit = q && list.find((it) => CapUI.fold([it.company, it.role, CapUI.hostOf(it.url)].join(' ')).includes(q));
      if (hit) ui.chip = hit.bucket;
    }
    if (CapUI.intent.offerChip != null) { // from Accueil's « à décider » figure: that chip
      const k = CapUI.intent.offerChip;
      delete CapUI.intent.offerChip;
      if (CHIPS.some(([c]) => c === k)) { ui.chip = k; ui.q = ''; }
    }
    if (!ui.chip || (ui.chip === 'evaluer' && !counts.evaluer)) ui.chip = defaultChip(counts);
    const sig = JSON.stringify([snap.generation, state.pending.map((p) => p.id + p.state), ui.chip, ui.sort]);
    CapUI.rebuild(root, 'offres', sig, () => {
      const { esc } = CapUI;
      if (!list.length) { root.innerHTML = CapUI.emptyBlock(...EMPTY); return; }
      const shown = list.filter((it) => it.bucket === ui.chip).sort(ui.sort === 'date' ? byDate : byScore);
      const chip = ([k, label]) => `<button type="button" class="fchip" data-chip="${k}" aria-pressed="${ui.chip === k}">${label}<span class="fchip-n">${counts[k]}</span></button>`;
      root.innerHTML = `<div class="toolbar">
          <div class="chips scroll" role="group" aria-label="Filtrer les offres">${CHIPS.filter(([k]) => k !== 'evaluer' || counts.evaluer).map(chip).join('')}</div>
          <label class="search"><span class="sr-only">Filtrer les offres</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
            <input id="offer-filter" type="search" placeholder="Entreprise, poste, site…" autocomplete="off" value="${esc(ui.q)}"></label>
          <div class="seg" role="group" aria-label="Trier">
            <button type="button" data-sort="score" aria-pressed="${ui.sort === 'score'}">Note</button><button type="button" data-sort="date" aria-pressed="${ui.sort === 'date'}">Date</button></div>
          <p class="count" id="offer-count" aria-live="polite"></p></div>
        <ul class="offers">${shown.map((it, i) => card(it, i, state)).join('')}</ul>
        <p class="empty-inline" id="offer-none" hidden>Aucune offre dans cette liste.</p>`;
    });
    const f = root.querySelector('#offer-filter');
    if (f && f.value !== ui.q) f.value = ui.q;
    applyFilter(root);
    if (CapUI.intent.openApp != null) { // from the home or the palette: open that application's sheet
      const n = CapUI.intent.openApp;
      delete CapUI.intent.openApp;
      if (globalThis.CapFiche) CapFiche.open(n);
    }
    if (!root.__capOffres) {
      root.__capOffres = true;
      root.addEventListener('input', (e) => { if (e.target.id === 'offer-filter') { ui.q = e.target.value; applyFilter(root); } });
      root.addEventListener('click', (e) => {
        const c = e.target.closest('[data-chip]');
        if (c) { ui.chip = c.dataset.chip; if (lastState) render(root, lastState); return; }
        const so = e.target.closest('[data-sort]');
        if (so) { ui.sort = so.dataset.sort; if (lastState) render(root, lastState); return; }
        const r = e.target.closest('[data-report]');
        if (r && lastSnap) { openReport(lastSnap, parseInt(r.dataset.report, 10)); return; }
        if (e.target.closest('a, button, input')) { const o = e.target.closest('.row-open'); if (!o) return; }
        const row = e.target.closest('.offer[data-num]');
        const n = row ? parseInt(row.dataset.num, 10) : NaN;
        if (Number.isInteger(n) && globalThis.CapFiche) CapFiche.open(n);
      });
    }
  }

  Screens.offres = { render };
})();
