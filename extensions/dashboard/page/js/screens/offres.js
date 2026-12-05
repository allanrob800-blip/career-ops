/*
 * Offres: the kept offers, the sent applications and the offers still to evaluate, filtered by chip (À décider /
 * Prêtes / Envoyées / À évaluer, each hidden when empty), sorted by score or date, text filter (also set from the
 * palette), report summary panel. Then two folded groups, each absent when empty: « À vérifier » (the sort could not
 * decide: « Garder » / « Écarter ») and « Écartées » (set aside by the sort or by the candidate, closed rows, offers
 * set aside at triage: « Remettre », except on a closed row). Rejected rows live in Suivi only.
 * A row opens the sheet (CapFiche).
 */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucune offre pour l\'instant', 'Lancez un scan dans career-ops pour en trouver de nouvelles : elles apparaîtront ici, triées par note.'];
  const ui = { q: '', chip: null, sort: 'score', open: { verifier: false, ecartees: false } };
  const CHIPS = [['decider', 'À décider'], ['pretes', 'Prêtes'], ['envoyees', 'Envoyées'], ['evaluer', 'À évaluer']];
  const GROUPS = [['verifier', 'À vérifier'], ['ecartees', 'Écartées']];
  const CLOSED = new Set(['Discarded', 'SKIP']); // in Écartées, without « Remettre » (decision 3 of the spec)
  const { isObj, txt, dossierOf, expectedOf, verdictOf, isKept, isADecider } = CapUI.rowParts;
  const askedUrls = new Set(); // « Remettre » of a triage offer written by this page (the listener may not have it yet)

  // Where a row goes, from the status it will have (pending requests counted) and its effective verdict:
  // { chips: [...] } in the list, { group } in a folded group, null nowhere (Rejected: Suivi only).
  function placeOf(a) {
    const st = expectedOf(a);
    if (st === 'Rejected') return null;
    if (CLOSED.has(st)) return { group: 'ecartees', closed: true };
    if (st !== 'Evaluated') return { chips: ['envoyees'] };
    const v = verdictOf(a);
    if (v === 'a_verifier') return { group: 'verifier' };
    if (v === 'ecarte') return { group: 'ecartees' };
    if (!isKept(a, st)) return null; // an unknown verdict
    return { chips: [...(isADecider(a) ? ['decider'] : []), ...(dossierOf(a) ? ['pretes'] : [])] };
  }

  // The one-line reason of a row in a group.
  function reasonOf(a, place) {
    if (place.closed) {
      if (a.offre_fermee !== true) return 'Refusée par toi';
      return CapUI.isoDay(a.last_change) ? `Offre fermée le ${CapUI.fmtDay(a.last_change)}` : 'Offre fermée';
    }
    if (isObj(a.tri) && a.tri.par_candidat === true && place.group === 'ecartees') return 'Écartée par toi';
    return isObj(a.tri) ? txt(a.tri.raison) : '';
  }

  // « vue sur 2 sites » for a card that absorbed duplicates (apps[i].sources: [{num, url}], itself first).
  function seenOn(a) {
    const src = Array.isArray(a.sources) ? a.sources.filter(isObj) : [];
    if (src.length < 2) return null;
    const hosts = src.map((s) => CapUI.hostOf(s.url));
    const sites = new Set(hosts.map((h, i) => h || `#${i}`)); // an unknown address counts as its own site
    return { label: sites.size >= 2 ? `vue sur ${sites.size} sites` : `vue ${src.length} fois`, title: hosts.filter(Boolean).join(', ') };
  }

  const stamp = (v) => (typeof v === 'string' ? v : '');
  function items(snap) {
    const reports = new Map((snap.reports || []).filter((r) => r && Number.isInteger(r.num)).map((r) => [r.num, r]));
    const out = [];
    for (const a of Array.isArray(snap.apps) ? snap.apps : []) {
      if (!isObj(a) || !Number.isInteger(a.num)) continue;
      const place = placeOf(a);
      if (!place) continue;
      out.push({
        key: `a${a.num}`, num: a.num, app: a, ...place,
        reason: place.group ? reasonOf(a, place) : '',
        company: CapUI.companyLabel(a), role: txt(a.role), url: a.url,
        score: typeof a.score === 'number' && Number.isFinite(a.score) ? a.score : null,
        report: reports.get(a.report_num) || null, date: a.date,
        at: place.closed ? stamp(a.last_change) || stamp(a.date) : isObj(a.tri) ? stamp(a.tri.at) : '',
      });
    }
    (Array.isArray(snap.offers) ? snap.offers : []).forEach((o, i) => {
      if (!isObj(o)) return;
      out.push({ key: `o${i}`, chips: ['evaluer'], company: txt(o.company) || CapUI.hostOf(o.url) || 'Entreprise non précisée',
        role: txt(o.role) || 'Poste non précisé', url: o.url, score: null, report: null, app: null, date: null });
    });
    (Array.isArray(snap.ecartees_triage) ? snap.ecartees_triage : []).forEach((e, i) => {
      if (!isObj(e) || typeof e.url !== 'string' || !CapUI.safeHref(e.url)) return;
      out.push({ key: `t${i}`, group: 'ecartees', triage: true, url: e.url, company: txt(e.company) || CapUI.hostOf(e.url) || 'Entreprise non précisée',
        role: txt(e.role), reason: txt(e.raison), score: null, app: null, at: stamp(e.at) });
    });
    return out;
  }

  const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1);
  const byDate = (a, b) => (CapUI.isoDay(b.date) ? b.date : '').localeCompare(CapUI.isoDay(a.date) ? a.date : '') || byScore(a, b);
  const byRecent = (a, b) => String(b.at || '').localeCompare(String(a.at || '')) || byScore(a, b);
  const hayOf = (it) => CapUI.fold([it.company, it.role, CapUI.hostOf(it.url)].join(' '));

  function card(it, i, state) {
    const { esc } = CapUI;
    const P = CapUI.rowParts;
    const href = CapUI.safeHref(it.url);
    const host = CapUI.hostOf(it.url);
    const score = it.score != null ? `<span class="score-num">${esc(CapUI.fmtNum(it.score))}</span><span class="score-max">/5</span>` : '<span class="score-none">à évaluer</span>';
    let badges = '';
    let seen = null;
    if (it.app) {
      const a = it.app;
      const d = P.dossierOf(a);
      badges = `${P.cvMark(a)}${d ? P.dossierBadge(d, a) : ''}${!d && a.prep_requested_at && a.status === 'Evaluated' ? '<span class="badge badge-pending">Dossier demandé</span>' : ''}${CapUI.ageBadge(a)}${P.pendingHtml(P.pendingFor(state, a.num))}`;
      seen = seenOn(a);
    }
    const open = it.app ? `<button type="button" class="row-open">${esc(it.company)}</button>` : esc(it.company);
    const meta = [
      host ? esc(host) : 'Lien indisponible',
      seen ? `<span class="seen-on"${seen.title ? ` title="${esc(seen.title)}"` : ''}>${esc(seen.label)}</span>` : '',
      it.date ? `évaluée le ${esc(CapUI.fmtDay(it.date))}` : '',
    ].filter(Boolean).join(' · ');
    return `<li class="card glass offer rise" style="--i:${Math.min(i, 8)}" ${it.app ? `data-num="${esc(it.num)}" ` : ''}data-hay="${esc(hayOf(it))}">
      <div class="score${it.score != null && it.score >= 4 ? ' is-high' : ''}">${score}</div>
      <div class="offer-main"><p class="offer-co">${open}</p><p class="offer-role">${esc(it.role)}</p>
        <div class="offer-badges">${badges}</div>
        <p class="offer-meta">${meta}</p></div>
      <div class="offer-actions">
        ${href ? `<a class="btn btn-soft" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Voir l'offre</span></a>` : ''}
        ${it.report ? `<button type="button" class="btn btn-soft" data-report="${esc(it.report.num)}">${CapUI.ICON.doc}<span>Rapport</span></button>` : ''}
      </div></li>`;
  }

  // ---- the folded groups ----
  // A sort request already asked for this row: the latest pending remettre / ecarter (this page's own included), or
  // the pending remettre_url of a triage offer.
  function asked(it, state) {
    if (it.triage) return askedUrls.has(it.url) || state.pending.some((p) => p.type === 'remettre_url' && p.url === it.url && p.state === 'pending');
    if (!globalThis.CapData || !CapData.pendingOf) return false;
    return !!(CapData.pendingOf(it.num, 'remettre') || CapData.pendingOf(it.num, 'ecarter'));
  }
  const DONE = '<span class="grp-done" role="status" tabindex="-1">Demandé</span>';
  const actBtn = (act, label) => `<button type="button" class="btn btn-soft grp-act" data-act="${act}">${label}</button>`;
  function groupRow(it, state) {
    const { esc } = CapUI;
    let acts = '';
    if (!it.closed) {
      if (asked(it, state)) acts = DONE;
      else if (it.group === 'verifier') acts = `${actBtn('remettre', 'Garder')}${actBtn('ecarter', 'Écarter')}`;
      else acts = actBtn(it.triage ? 'remettre_url' : 'remettre', 'Remettre');
    }
    const href = it.triage ? CapUI.safeHref(it.url) : null;
    const name = it.app ? `<button type="button" class="row-open grp-co">${esc(it.company)}</button>`
      : href ? `<a class="grp-co grp-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(it.company)}</a>` : `<span class="grp-co">${esc(it.company)}</span>`;
    const sub = [it.role, it.score != null ? `${CapUI.fmtNum(it.score)}/5` : ''].filter(Boolean).map(esc).join(' · ');
    const target = it.triage ? `data-url="${esc(it.url)}"` : `data-num="${esc(it.num)}"`;
    return `<li class="grp-row" ${target} data-hay="${esc(hayOf(it))}">
      <div class="grp-main">${name}${sub ? `<span class="grp-sub">${sub}</span>` : ''}${it.reason ? `<span class="grp-why" title="${esc(it.reason)}">${esc(it.reason)}</span>` : ''}</div>
      ${acts ? `<div class="grp-acts">${acts}</div>` : ''}</li>`;
  }
  function groupHtml(key, label, rows, state) {
    if (!rows.length) return '';
    const open = ui.open[key];
    return `<section class="grp" data-grp="${key}">
      <button type="button" class="grp-toggle glass" id="grp-${key}-btn" aria-expanded="${open}" aria-controls="grp-${key}"><span class="grp-label">${label} (${rows.length})</span><svg class="grp-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
      <ul class="grp-list card glass" id="grp-${key}"${open ? '' : ' hidden'}>${rows.map((it) => groupRow(it, state)).join('')}</ul></section>`;
  }
  function setOpen(root, key, open) {
    ui.open[key] = open;
    const btn = root.querySelector(`#grp-${key}-btn`), list = root.querySelector(`#grp-${key}`);
    if (btn) btn.setAttribute('aria-expanded', String(open));
    if (list) list.hidden = !open;
  }

  // The text filter: the list's cards and the groups' rows (only while the list, and so the field, is shown).
  function applyFilter(root) {
    const field = root.querySelector('#offer-filter');
    const q = field ? CapUI.fold(ui.q.trim()) : '';
    let shown = 0;
    for (const li of root.querySelectorAll('.offer[data-hay], .grp-row[data-hay]')) {
      const ok = !q || li.dataset.hay.includes(q);
      li.hidden = !ok;
      if (ok && li.classList.contains('offer')) shown++;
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

  // « Garder » / « Écarter » / « Remettre »: one request, the button disabled meanwhile; then « Demandé » in its place.
  async function sortAction(root, btn) {
    if (btn.disabled) return;
    const row = btn.closest('.grp-row');
    const acts = row && row.querySelector('.grp-acts');
    if (!acts) return;
    const act = btn.dataset.act;
    const num = Number(row.dataset.num), url = row.dataset.url;
    acts.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      if (act === 'remettre_url') { await CapData.requestRemettreUrl(url); askedUrls.add(url); }
      else if (act === 'ecarter') await CapData.requestEcarter(num);
      else await CapData.requestRemettre(num);
      if (acts.isConnected) { acts.innerHTML = DONE; acts.firstChild.focus(); }
    } catch (ex) {
      acts.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      CapUI.toast((ex && ex.message) || 'La demande n\'a pas pu être enregistrée.', 'error');
    }
  }

  let lastSnap = null;
  let lastState = null;
  function render(root, state) {
    if (globalThis.CapFiche) CapFiche.refresh(state);
    if (!CapUI.gate(root, state, EMPTY)) return;
    const snap = state.snapshot;
    lastSnap = snap;
    lastState = state;
    const all = items(snap);
    const list = all.filter((it) => it.chips);
    const groups = Object.fromEntries(GROUPS.map(([k]) => [k, all.filter((it) => it.group === k).sort(k === 'verifier' ? byScore : byRecent)]));
    const counts = Object.fromEntries(CHIPS.map(([k]) => [k, list.filter((it) => it.chips.includes(k)).length]));
    let reveal = null; // a row or a group to scroll to once painted
    if (CapUI.intent.offerQuery != null) { // from the ⌘K palette: show that offer, on the chip or in the group that holds it
      ui.q = String(CapUI.intent.offerQuery);
      delete CapUI.intent.offerQuery;
      const q = CapUI.fold(ui.q.trim());
      const hit = q && (list.find((it) => hayOf(it).includes(q)) || all.find((it) => it.group && hayOf(it).includes(q)));
      if (hit && hit.chips) ui.chip = hit.chips[0];
      else if (hit) { ui.open[hit.group] = true; reveal = `#grp-${hit.group} .grp-row:not([hidden])`; }
    }
    if (CapUI.intent.offerChip != null) { // from Accueil's « à décider » figure: that chip
      const k = CapUI.intent.offerChip;
      delete CapUI.intent.offerChip;
      if (CHIPS.some(([c]) => c === k)) { ui.chip = k; ui.q = ''; }
    }
    if (CapUI.intent.offerGroup != null) { // from Accueil's « À vérifier (n) »: that group, unfolded
      const k = CapUI.intent.offerGroup;
      delete CapUI.intent.offerGroup;
      if (groups[k] && groups[k].length) { ui.open[k] = true; ui.q = ''; reveal = `#grp-${k}-btn`; }
    }
    if (!ui.chip || !counts[ui.chip]) ui.chip = counts.pretes ? 'pretes' : (CHIPS.find(([k]) => counts[k]) || [null])[0];
    const sig = JSON.stringify([snap.generation, state.pending.map((p) => p.id + p.state), ui.chip, ui.sort, [...askedUrls]]);
    CapUI.rebuild(root, 'offres', sig, () => {
      const { esc } = CapUI;
      if (!list.length && !groups.verifier.length && !groups.ecartees.length) { root.innerHTML = CapUI.emptyBlock(...EMPTY); return; }
      const grp = GROUPS.map(([k, label]) => groupHtml(k, label, groups[k], state)).join('');
      if (!list.length) { root.innerHTML = `<div class="grps">${grp}</div>`; return; }
      const shown = list.filter((it) => it.chips.includes(ui.chip)).sort(ui.sort === 'date' ? byDate : byScore);
      const chip = ([k, label]) => `<button type="button" class="fchip" data-chip="${k}" aria-pressed="${ui.chip === k}">${label}<span class="fchip-n">${counts[k]}</span></button>`;
      root.innerHTML = `<div class="toolbar">
          <div class="chips scroll" role="group" aria-label="Filtrer les offres">${CHIPS.filter(([k]) => counts[k]).map(chip).join('')}</div>
          <label class="search"><span class="sr-only">Filtrer les offres</span>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
            <input id="offer-filter" type="search" placeholder="Entreprise, poste, site…" autocomplete="off" value="${esc(ui.q)}"></label>
          <div class="seg" role="group" aria-label="Trier">
            <button type="button" data-sort="score" aria-pressed="${ui.sort === 'score'}">Note</button><button type="button" data-sort="date" aria-pressed="${ui.sort === 'date'}">Date</button></div>
          <p class="count" id="offer-count" aria-live="polite"></p></div>
        <ul class="offers">${shown.map((it, i) => card(it, i, state)).join('')}</ul>
        <p class="empty-inline" id="offer-none" hidden>Aucune offre dans cette liste.</p>
        ${grp ? `<div class="grps">${grp}</div>` : ''}`;
    });
    for (const [k] of GROUPS) setOpen(root, k, ui.open[k]); // an unfolding asked by an intent, without a rebuild
    const f = root.querySelector('#offer-filter');
    if (f && f.value !== ui.q) f.value = ui.q;
    applyFilter(root);
    if (reveal) { // after the paint (and any focus the navigation restores)
      requestAnimationFrame(() => { const el = root.querySelector(reveal); if (el) el.scrollIntoView({ block: 'center' }); });
    }
    if (CapUI.intent.openApp != null) { // from the home or the palette: open that application's sheet
      const n = CapUI.intent.openApp;
      delete CapUI.intent.openApp;
      if (globalThis.CapFiche) CapFiche.open(n);
    }
    if (!root.__capOffres) {
      root.__capOffres = true;
      root.addEventListener('input', (e) => { if (e.target.id === 'offer-filter') { ui.q = e.target.value; applyFilter(root); } });
      root.addEventListener('click', (e) => {
        const g = e.target.closest('.grp-toggle');
        if (g) { const k = g.closest('[data-grp]').dataset.grp; setOpen(root, k, !ui.open[k]); return; }
        const act = e.target.closest('.grp-act');
        if (act) { sortAction(root, act); return; }
        const c = e.target.closest('[data-chip]');
        if (c) { ui.chip = c.dataset.chip; if (lastState) render(root, lastState); return; }
        const so = e.target.closest('[data-sort]');
        if (so) { ui.sort = so.dataset.sort; if (lastState) render(root, lastState); return; }
        const r = e.target.closest('[data-report]');
        if (r && lastSnap) { openReport(lastSnap, parseInt(r.dataset.report, 10)); return; }
        if (e.target.closest('a, button, input')) { const o = e.target.closest('.row-open'); if (!o) return; }
        // a card opens on a click anywhere; a group row only on its name (its buttons sit where a second click would land)
        const row = e.target.closest('.offer[data-num]') || e.target.closest('.row-open')?.closest('.grp-row[data-num]');
        const n = row ? parseInt(row.dataset.num, 10) : NaN;
        if (Number.isInteger(n) && globalThis.CapFiche) CapFiche.open(n);
      });
    }
  }

  Screens.offres = { render };
})();
