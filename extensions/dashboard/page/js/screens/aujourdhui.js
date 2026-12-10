/* Cap — Aujourd'hui. Top to bottom on a phone, each block left out when it has nothing to show:
 *   1. the banner of soucis (CapSoucis): the most serious, what to do, the others behind « Voir les N soucis »;
 *      then « Réparations » (snapshot.corrections): what Cap repaired, « Annuler » on a code fix in service;
 *   2. « Cette semaine » (snapshot.bilan): four bars proportional to the postings seen, then the last run's line;
 *   3. two figures: candidatures envoyées, relances à faire (CapUI.suivi: the rows and « À relancer » of Candidatures);
 *   4. « Prochain entretien »: the first Outlook event within 14 days, or « Autoriser Outlook » when the calendar
 *      waits for the candidate's approval;
 *   5. « Réponses des recruteurs »: the open status proposals, « Confirmer » / « Ignorer » (CapUI.proposals);
 *   6. « Meilleures offres du moment »: the 3 best kept offers, by score; a row opens the offer's sheet.
 * From 900px, two columns: banner, answers and interview on the left; week, figures and offers on the right.
 * The first paint with content, once the stored visit is known, records this visit (settings/visite); the soucis count
 * refusals since the visit stored before this page session (CapData's visit_previous). Classic script. */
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
  const ui = { bannerOpen: false, visited: false, proposals: new Map(), asked: new Map(), wake: undefined }; // asked: key -> woke (undefined: not known yet)
  const PENDING = { state: 'pending' };
  const CORR_STATES = { en_service: 'Réparé', a_valider: 'À valider', bloquee: 'Bloquée', annulee: 'Annulée' };
  const CORR_ID = /^c-[a-z0-9-]{8,32}$/;
  const askedLine = (key) => CapUI.requestLine(PENDING, ui.asked.get(key), ui.wake);
  const doneHtml = (key, id) => `<span class="acts-done" id="${id}" role="status" tabindex="-1">${CapUI.esc(askedLine(key))}</span>`;

  // ---- the blocks: markup, '' when empty ----
  function bannerHtml(soucis) {
    const { esc } = CapUI;
    if (!soucis.length) return '';
    const [first, ...rest] = soucis;
    const key = first.repair ? `repair:${first.repair}` : '';
    const repair = !key ? '' : ui.asked.has(key) ? doneHtml(key, 'repair-line')
      : `<button type="button" class="btn btn-soft banner-repair" id="repair-btn" data-repair="${esc(first.repair)}">Faire réparer</button>`;
    const more = rest.length ? `<button type="button" class="banner-more" id="soucis-more" aria-expanded="${ui.bannerOpen}" aria-controls="soucis-list">Voir les ${soucis.length} soucis</button>
      <ul class="banner-list" id="soucis-list"${ui.bannerOpen ? '' : ' hidden'}>${rest.map((s) => `<li><p class="souci-t">${esc(s.titre)}</p><p class="souci-a">${esc(s.action)}</p></li>`).join('')}</ul>` : '';
    return `<section class="banner" id="today-banner" data-block="banner" role="status" aria-labelledby="banner-title">
      <span class="banner-ico">${WARN_ICON}</span>
      <div class="banner-text"><p class="banner-title" id="banner-title">${esc(first.titre)}</p><p class="banner-action">${esc(first.action)}</p>${repair}${more}</div></section>`;
  }

  // « Réparations »: what Cap repaired by itself (snapshot.corrections, untrusted), newest first.
  function repairsHtml(snap) {
    const { esc } = CapUI;
    const items = (Array.isArray(snap.corrections) ? snap.corrections : [])
      .filter((c) => isObj(c) && Object.hasOwn(CORR_STATES, c.etat))
      .map((c, i) => ({ c, i, t: Date.parse(txt(c.at)) }))
      .sort((a, b) => ((Number.isNaN(b.t) ? -Infinity : b.t) - (Number.isNaN(a.t) ? -Infinity : a.t)) || (a.i - b.i));
    if (!items.length) return '';
    const rows = items.map(({ c, t }) => {
      const day = Number.isNaN(t) ? '—' : CapUI.fmtDay(CapUI.rowParts.parisDay.format(new Date(t)));
      const href = CapUI.safeHref(c.pr_url);
      const key = `annuler:${txt(c.id)}`;
      const undo = c.type === 'code' && c.etat === 'en_service' && CORR_ID.test(txt(c.id));
      const acts = [
        href ? `<a class="btn btn-soft" href="${esc(href)}" target="_blank" rel="noopener">Voir la correction</a>` : '',
        undo ? (ui.asked.has(key) ? doneHtml(key, `annuler-line-${txt(c.id)}`)
          : `<button type="button" class="btn btn-soft" data-annuler="${esc(txt(c.id))}">Annuler</button>`) : '',
      ].join('');
      return `<li class="repair-row"><p class="repair-t">${esc(txt(c.resume) || 'Réparation')}</p><p class="repair-s">${esc(`${day} · ${CORR_STATES[c.etat]}`)}</p>${acts ? `<div class="acts">${acts}</div>` : ''}</li>`;
    }).join('');
    return `<section class="group" id="reparations" data-block="reparations" aria-labelledby="reparations-title"><h2 class="group-title" id="reparations-title">Réparations</h2>
      <ul class="group-list repair-list">${rows}</ul></section>`;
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

  // The same figures as Candidatures (CapUI.suivi): its rows, and the rows of its « À relancer ».
  function figuresHtml(snap) {
    const { envoyees: sent, due } = CapUI.suivi(snap);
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

  // ---- this visit, recorded once the stored one is known (CapData keeps that one as visit_previous) ----
  function recordVisit(state) {
    if (ui.visited || !state.visit_previous_loaded || !globalThis.CapData) return;
    ui.visited = true;
    try { Promise.resolve(CapData.saveVisit(new Date().toISOString())).catch(() => {}); } catch { /* the next page load tries again */ }
  }

  function render(root, state, ctx = {}) {
    if (!CapUI.gate(root, state, EMPTY)) return;
    recordVisit(state);
    ui.wake = ctx.wake;
    const snap = state.snapshot;
    const apps = (Array.isArray(snap.apps) ? snap.apps : []).filter((a) => isObj(a) && Number.isInteger(a.num));
    const soucis = globalThis.CapSoucis ? CapSoucis.list(state, ctx, Date.now()) : [];
    // A « Faire réparer » already asked is forgotten once its souci no longer offers a repair (repaired, or gone): the
    // next failure shows the button again, not the old request line.
    const repairs = new Set(soucis.map((s) => s.repair).filter(Boolean));
    for (const k of [...ui.asked.keys()]) if (k.startsWith('repair:') && !repairs.has(k.slice(7))) ui.asked.delete(k);
    const proposals = CapUI.proposals.open(snap);
    const b = {
      banner: bannerHtml(soucis), repairs: repairsHtml(snap), week: weekHtml(snap), figures: figuresHtml(snap), interview: interviewHtml(ctx),
      answers: answersHtml(proposals, apps), offers: offersHtml(topOffers(apps)),
    };
    const main = b.banner + b.repairs + b.answers + b.interview;
    const side = b.week + b.figures + b.offers;
    const html = wide.matches && main && side
      ? `<div class="today is-wide"><div class="today-col" data-col="main">${main}</div><div class="today-col" data-col="side">${side}</div></div>`
      : `<div class="today">${b.banner}${b.repairs}${b.week}${b.figures}${b.interview}${b.answers}${b.offers}</div>`;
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

  // « Faire réparer » / « Annuler »: one request, the button becomes its state line (« Demandé », then « Envoyée à Claude »
  // or « Ce sera fait à la routine de demain matin »).
  async function ask(btn, key, lineId, start) {
    if (btn.disabled) return;
    btn.disabled = true;
    const req = start();
    const wake = globalThis.CapWake ? CapWake.after(req, btn) : null;
    try { await req; } catch (e) {
      btn.disabled = false;
      CapUI.toast((e && e.message) || 'La demande n\'a pas pu être enregistrée.');
      return;
    }
    ui.asked.set(key, undefined);
    const show = () => {
      const cur = document.getElementById(lineId);
      if (cur) { cur.textContent = askedLine(key); return cur; }
      return null;
    };
    const hadFocus = btn.isConnected && (document.activeElement === btn || document.activeElement === document.body);
    if (btn.isConnected) { btn.outerHTML = doneHtml(key, lineId); if (hadFocus) document.getElementById(lineId)?.focus(); }
    if (!wake) return;
    const r = await wake;
    ui.asked.set(key, !!(r && r.woke));
    show();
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
      const rep = e.target.closest('[data-repair]');
      if (rep) { const k = rep.dataset.repair; ask(rep, `repair:${k}`, 'repair-line', () => CapData.requestDepanner(k)); return; }
      const ann = e.target.closest('[data-annuler]');
      if (ann) { const id = ann.dataset.annuler; ask(ann, `annuler:${id}`, `annuler-line-${id}`, () => CapData.requestAnnulerCorrection(id)); return; }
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
