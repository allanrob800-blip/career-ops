/* Cap — Aujourd'hui. Top to bottom on a phone, each block left out when it has nothing to show:
 *   1. the banner of soucis (CapSoucis): the most serious, what to do, the others behind « Voir les N soucis »;
 *   2. « Cette semaine » (snapshot.bilan): four bars proportional to the postings seen, then the last run's line;
 *   3. two figures: candidatures envoyées, relances à faire (snapshot.followups_due);
 *   4. « Prochain entretien »: the first Outlook event within 14 days, or « Autoriser Outlook » when the calendar
 *      waits for the candidate's approval;
 *   5. « Réponses des recruteurs »: the open status proposals, « Confirmer » / « Ignorer » (CapUI.proposals);
 *   6. « Meilleures offres du moment »: the 3 best kept offers, by score; a row opens the offer's sheet.
 * From 900px, two columns: banner, answers and interview on the left; week, figures and offers on the right.
 * The first paint with content records the visit (settings/visite); the soucis count refusals since the visit read
 * before it. Classic script. */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Rien à afficher pour l\'instant', 'Les offres et les candidatures apparaîtront ici après la prochaine synchronisation.'];
  const HORIZON_DAYS = 14;
  const TOP_N = 3;
  const WEEK = [['vues', 'Annonces vues'], ['gardees', 'Gardées au filtre'], ['evaluees', 'Évaluées en détail'], ['retenues', 'Notées 4/5 ou plus']];
  const WARN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/></svg>';
  const wide = globalThis.matchMedia ? matchMedia('(min-width: 900px)') : { matches: false };
  const { isObj, txt, isKept } = CapUI.rowParts;
  const ui = { bannerOpen: false, since: undefined, proposals: new Map() };

  // ---- the blocks: markup, '' when empty ----
  function bannerHtml(soucis) {
    const { esc } = CapUI;
    if (!soucis.length) return '';
    const [first, ...rest] = soucis;
    const more = rest.length ? `<button type="button" class="banner-more" id="soucis-more" aria-expanded="${ui.bannerOpen}" aria-controls="soucis-list">Voir les ${soucis.length} soucis</button>
      <ul class="banner-list" id="soucis-list"${ui.bannerOpen ? '' : ' hidden'}>${rest.map((s) => `<li><p class="souci-t">${esc(s.titre)}</p><p class="souci-a">${esc(s.action)}</p></li>`).join('')}</ul>` : '';
    return `<section class="banner" id="today-banner" data-block="banner" role="status" aria-labelledby="banner-title">
      <span class="banner-ico">${WARN_ICON}</span>
      <div class="banner-text"><p class="banner-title" id="banner-title">${esc(first.titre)}</p><p class="banner-action">${esc(first.action)}</p>${more}</div></section>`;
  }

  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  function lastRunLine(d) {
    if (!isObj(d)) return '';
    const n = WEEK.map(([k]) => count(d[k]));
    const t = typeof d.at === 'string' ? Date.parse(d.at) : NaN;
    if (n.includes(null) || Number.isNaN(t)) return '';
    const day = CapUI.rowParts.parisDay.format(new Date(t));
    const today = CapUI.today();
    const when = day === today ? 'Ce matin' : day === CapUI.addDays(today, -1) ? 'Hier' : `Le ${CapUI.fmtDay(day)}`;
    const [vues, gardees, evaluees, retenues] = n;
    return `${when} : ${CapUI.plural(vues, 'vue', 'vues')}, ${CapUI.plural(gardees, 'gardée', 'gardées')}, ${CapUI.plural(evaluees, 'évaluée', 'évaluées')}, ${CapUI.fmtNum(retenues)} à 4/5 ou plus.`;
  }
  function weekHtml(snap) {
    const { esc } = CapUI;
    const b = snap.bilan;
    const w = isObj(b) && isObj(b.semaine) ? b.semaine : null;
    const n = w ? WEEK.map(([k]) => count(w[k])) : [null];
    if (n.includes(null)) return ''; // an older snapshot, or a malformed bilan: no week
    const pct = (v) => (n[0] > 0 ? Math.min(100, (v / n[0]) * 100) : 0).toFixed(2);
    const rows = WEEK.map(([k, label], i) => `<li class="wk-row wk-${k}"><span class="wk-head"><span class="wk-label">${label}</span><strong class="wk-n">${esc(CapUI.fmtNum(n[i]))}</strong></span>
      <span class="wk-track" aria-hidden="true"><span class="wk-fill" style="width:${pct(n[i])}%"></span></span></li>`).join('');
    const last = lastRunLine(b.dernier_passage);
    return `<section class="group" id="week" data-block="week" aria-labelledby="week-title"><h2 class="group-title" id="week-title">Cette semaine</h2>
      <div class="card wk"><ul class="wk-list">${rows}</ul>${last ? `<p class="wk-last">${esc(last)}</p>` : ''}</div></section>`;
  }

  function figuresHtml(snap, apps) {
    const sent = apps.filter((a) => CapUI.inSuivi(a)).length;
    const due = (Array.isArray(snap.followups_due) ? snap.followups_due : []).filter(isObj).length;
    if (!sent && !due) return '';
    const fig = (n, one, many, cls) => `<a class="fig${cls}" href="#candidatures"><span class="fig-n">${CapUI.esc(CapUI.fmtNum(n))}</span> <span class="fig-l">${n > 1 ? many : one}</span></a>`;
    return `<nav class="figs" id="figures" data-block="figures" aria-label="En chiffres">${fig(sent, 'candidature envoyée', 'candidatures envoyées', '')}${fig(due, 'relance à faire', 'relances à faire', due ? ' fig-warn' : '')}</nav>`;
  }

  // A row that is not a link: the same look as CapUI.rowHtml, no chevron, no action.
  function staticRow(name, title, sub) {
    const { esc } = CapUI;
    const l = CapUI.logo(name);
    return `<li><div class="row row-static"><span class="logo" style="--logo:${l.bg}" aria-hidden="true">${esc(l.initials)}</span>
      <span class="row-text"><span class="row-title">${esc(title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span></div></li>`;
  }
  function interviewHtml(ctx) {
    const o = ctx.outlook;
    const cal = isObj(o) && isObj(o.calendar) ? o.calendar : null;
    const head = '<section class="group" id="next-interview" data-block="interview" aria-labelledby="interview-title"><h2 class="group-title" id="interview-title">Prochain entretien</h2>';
    if (cal && cal.canAuthorize) {
      return `${head}<div class="card auth"><p>Outlook attend votre accord pour lire l'agenda.</p>
        <button type="button" class="btn btn-acc" id="outlook-authorize" data-authorize${cal.authorizing ? ' disabled' : ''}>Autoriser Outlook</button></div></section>`;
    }
    const next = CapUI.upcomingEvents(o, CapUI.today(), HORIZON_DAYS)[0];
    if (!next) return '';
    const e = next.e;
    const company = txt(e.company);
    const title = txt(e.subject) || 'Entretien';
    const sub = [CapUI.fmtLong(next.day), txt(e.time) || 'Toute la journée', company].filter(Boolean).join(' · ');
    const href = CapUI.safeHref(e.webLink);
    const row = href ? CapUI.rowHtml({ logo: company || title, title, sub, href }) : staticRow(company || title, title, sub);
    return `${head}<ul class="group-list">${row}</ul></section>`;
  }

  function answersHtml(list, apps) {
    if (!list.length) return '';
    const byNum = new Map(apps.map((a) => [a.num, a]));
    return `<section class="group" id="answers" data-block="answers" aria-labelledby="answers-title"><h2 class="group-title" id="answers-title">Réponses des recruteurs</h2>
      <ul class="group-list prop-list">${list.map((p) => CapUI.proposals.html(p, byNum.get(p.ref))).join('')}</ul></section>`;
  }

  const scoreOf = (a) => (typeof a.score === 'number' && Number.isFinite(a.score) ? a.score : null);
  function topOffers(apps) {
    const s = (a) => scoreOf(a) ?? -Infinity;
    return apps.filter((a) => isKept(a)).sort((x, y) => (s(y) - s(x)) || (x.num - y.num)).slice(0, TOP_N);
  }
  function offersHtml(list) {
    if (!list.length) return '';
    const rows = list.map((a) => {
      const co = CapUI.companyLabel(a);
      const score = scoreOf(a);
      return CapUI.rowHtml({
        logo: co, title: txt(a.role) || co, sub: [co, txt(a.commune)].filter(Boolean).join(', '),
        pill: score === null ? '' : CapUI.pillHtml(CapUI.fmtNum(score), score >= 4 ? 'good' : 'neutral'),
        attrs: { 'data-open': a.num, 'aria-label': `${txt(a.role) || co}, ${co}${score === null ? '' : `, note ${CapUI.fmtNum(score)} sur 5`}` },
      });
    }).join('');
    return `<section class="group" id="top-offers" data-block="offers" aria-labelledby="top-offers-title"><h2 class="group-title" id="top-offers-title">Meilleures offres du moment</h2>
      <ul class="group-list">${rows}</ul></section>`;
  }

  // ---- the visit: read once (the reference of « refused since the last visit »), then this one is recorded ----
  function recordVisit(state) {
    if (ui.since !== undefined || !state.visit_loaded || !globalThis.CapData) return;
    ui.since = state.visit && typeof state.visit.at === 'string' ? state.visit.at : null;
    try { Promise.resolve(CapData.saveVisit(new Date().toISOString())).catch(() => {}); } catch { /* the next page load tries again */ }
  }

  function render(root, state, ctx = {}) {
    if (!CapUI.gate(root, state, EMPTY)) return;
    recordVisit(state);
    const snap = state.snapshot;
    const apps = (Array.isArray(snap.apps) ? snap.apps : []).filter((a) => isObj(a) && Number.isInteger(a.num));
    const soucis = globalThis.CapSoucis ? CapSoucis.list(state, ui.since === undefined ? ctx : { ...ctx, since: ui.since }, Date.now()) : [];
    const proposals = CapUI.proposals.open(snap);
    const b = {
      banner: bannerHtml(soucis), week: weekHtml(snap), figures: figuresHtml(snap, apps), interview: interviewHtml(ctx),
      answers: answersHtml(proposals, apps), offers: offersHtml(topOffers(apps)),
    };
    const main = b.banner + b.answers + b.interview;
    const side = b.week + b.figures + b.offers;
    const html = wide.matches && main && side
      ? `<div class="today is-wide"><div class="today-col" data-col="main">${main}</div><div class="today-col" data-col="side">${side}</div></div>`
      : `<div class="today">${b.banner}${b.week}${b.figures}${b.interview}${b.answers}${b.offers}</div>`;
    CapUI.rebuild(root, 'aujourdhui', html, () => { root.innerHTML = html; });
    ui.proposals = new Map(proposals.map((p) => [p.id, p]));
  }

  // « Confirmer » / « Ignorer », then the row leaves, and its group once empty.
  async function settle(li, confirm) {
    if (!(await CapUI.proposals.settle(li, ui.proposals.get(li.dataset.proposal), confirm))) return;
    const group = li.closest('#answers');
    li.remove();
    if (group && !group.querySelector('[data-proposal]')) group.remove();
    const next = document.querySelector('#answers [data-confirm]');
    if (next && (!document.activeElement || document.activeElement === document.body)) next.focus();
  }

  function bind(root) {
    if (root.__capToday) return;
    root.__capToday = true;
    root.addEventListener('click', (e) => {
      const more = e.target.closest('#soucis-more');
      if (more) {
        ui.bannerOpen = !ui.bannerOpen;
        more.setAttribute('aria-expanded', String(ui.bannerOpen));
        const l = root.querySelector('#soucis-list');
        if (l) l.hidden = !ui.bannerOpen;
        return;
      }
      const act = e.target.closest('[data-confirm], [data-ignore]');
      if (act) { const li = act.closest('[data-proposal]'); if (li) settle(li, act.hasAttribute('data-confirm')); return; }
      if (e.target.closest('[data-authorize]')) { if (globalThis.CapOutlook) CapOutlook.authorize('calendar'); return; }
      const row = e.target.closest('[data-open]');
      if (!row) return;
      const n = parseInt(row.dataset.open, 10);
      if (Number.isInteger(n) && globalThis.CapApp) CapApp.openApp(n);
    });
  }
  // Crossing 900px changes the layout: repaint.
  if (typeof wide.addEventListener === 'function') wide.addEventListener('change', () => { if (globalThis.CapApp) CapApp.setContext({}); });

  Screens.aujourdhui = { render(root, state, ctx) { bind(root); render(root, state, ctx); } };
})();
