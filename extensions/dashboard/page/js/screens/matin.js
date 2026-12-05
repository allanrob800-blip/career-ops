/*
 * CapMatin: the morning screen (« écran du matin »), shown over the tabs at the first opening of a Paris day when
 * something is new since the last visit: the greeting and « depuis ta visite de … », then the new kept offers (best
 * score first, one by one), the replies, the offers to check (with the question to settle) and the ones set aside
 * (sliding in with their reason). Each group is left out when empty. app.js decides when it opens and closes it and
 * records the visit; this file only selects and draws. Classic script.
 * Everything read from the db or Outlook is untrusted: markup only through CapUI.esc.
 */
(() => {
  'use strict';
  const DAY_MS = 86400000;
  const MAX_SHOWN = 8; // offers and set-aside ones: beyond, « et {n} autres »
  const STEP_MS = 90; // offers appear one by one, this far apart
  const OUT_MS = 1400; // a set-aside offer appears, then slides left and dims
  const RISE_MS = 550;
  const VERDICTS = ['garde', 'a_verifier', 'ecarte'];
  const parisDayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const PROPOSAL_ID = /^p-[0-9a-f]{16}$/;

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const txt = (v) => (typeof v === 'string' ? v.trim() : '');
  const msOf = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v));
  const at = (v) => (typeof v === 'string' ? Date.parse(v) : NaN);
  const dayOf = (ms) => parisDayFmt.format(new Date(ms));
  // Strictly after the last visit; without a visit, within the last 24 hours.
  const sinceOf = (visitAt, now) => { const v = at(visitAt); return Number.isNaN(v) ? msOf(now) - DAY_MS : v; };
  const score = (a) => (typeof a.score === 'number' && Number.isFinite(a.score) ? a.score : -Infinity);

  // { offres, verifier, reponses, ecartees }: what is new since visitAt (null: the last 24 hours) at `now`.
  // `state` is the CapData state, with `outlook` (CapOutlook's state) when the page has it.
  function items(state, visitAt, now) {
    const out = { offres: [], verifier: [], reponses: [], ecartees: [] };
    const snap = state && state.snapshot;
    if (!isObj(snap)) return out;
    const since = sinceOf(visitAt, now);
    const fresh = (v) => { const t = at(v); return !Number.isNaN(t) && t > since; };
    const byVerdict = { garde: [], a_verifier: [], ecarte: [] };
    for (const a of Array.isArray(snap.apps) ? snap.apps : []) {
      if (!isObj(a) || !Number.isInteger(a.num) || !fresh(a.first_seen_at)) continue;
      // An Evaluated offer with no tri yet (step 9 bis skipped or failed) counts as kept, as on Offres and Accueil.
      if (a.tri == null && a.status === 'Evaluated') byVerdict.garde.push(a);
      else if (isObj(a.tri) && VERDICTS.includes(a.tri.verdict)) byVerdict[a.tri.verdict].push(a);
    }
    const best = (x, y) => (score(y) - score(x)) || (x.num - y.num);
    out.offres = byVerdict.garde.sort(best);
    out.verifier = byVerdict.a_verifier.sort(best).map((a) => ({ kind: 'app', app: a, raison: txt(a.tri.raison) }));
    out.ecartees = byVerdict.ecarte.map((a) => ({
      kind: 'app', num: a.num, company: CapUI.companyLabel(a), role: txt(a.role),
      raison: txt(a.tri.raison) || (a.tri.par_candidat === true ? 'Écartée par toi' : ''), t: at(a.first_seen_at),
    }));
    for (const e of Array.isArray(snap.ecartees_triage) ? snap.ecartees_triage : []) {
      if (!isObj(e) || !fresh(e.at)) continue;
      out.ecartees.push({ kind: 'triage', company: txt(e.company) || CapUI.hostOf(e.url) || 'Entreprise non précisée', role: txt(e.role), raison: txt(e.raison), t: at(e.at) });
    }
    out.ecartees.sort((x, y) => y.t - x.t);

    // replies: status proposals still to confirm, whose e-mail is newer than the visit
    const handled = globalThis.CapData ? CapData.handledIds() : new Set();
    const seen = new Set();
    for (const p of Array.isArray(snap.proposals) ? snap.proposals : []) {
      if (!isObj(p) || typeof p.id !== 'string' || !PROPOSAL_ID.test(p.id) || seen.has(p.id) || handled.has(p.id)) continue;
      if (!Number.isInteger(p.ref) || !CapUI.STATUSES.includes(p.to_status) || !isObj(p.evidence) || !fresh(p.evidence.date)) continue;
      const expected = globalThis.CapData && CapData.expectedStatus ? CapData.expectedStatus(p.ref) : null;
      if (expected === p.to_status) continue;
      seen.add(p.id);
      out.reponses.push({ kind: 'proposal', company: txt(p.company), from_status: p.from_status, to_status: p.to_status,
        subject: txt(p.evidence.subject), from: txt(p.evidence.from), t: at(p.evidence.date) });
    }
    // and the e-mails of a followed company received since, while Outlook is readable
    const o = state.outlook;
    if (isObj(o) && isObj(o.mail) && o.mail.status === 'ok' && Array.isArray(o.messages)) {
      for (const m of o.messages) {
        if (!isObj(m) || m.company == null || m.handled || !fresh(m.receivedDateTime)) continue;
        out.reponses.push({ kind: 'mail', company: txt(String(m.company)), subject: txt(m.subject), from: txt(m.senderName) || txt(m.sender), t: at(m.receivedDateTime) });
      }
    }
    out.reponses.sort((x, y) => y.t - x.t);
    return out;
  }

  const any = (it) => it.offres.length + it.verifier.length + it.reponses.length + it.ecartees.length > 0;

  // True when the last visit is from an earlier Paris day (or there is none) and something is new since.
  function shouldShow(state, now) {
    if (!state || !isObj(state.snapshot)) return false;
    const visitAt = isObj(state.visit) ? state.visit.at : null;
    const v = at(visitAt);
    if (!Number.isNaN(v) && dayOf(v) >= dayOf(msOf(now))) return false;
    return any(items(state, Number.isNaN(v) ? null : visitAt, now));
  }

  // ---- drawing ----
  // « 8 h 05 », as on Accueil (no leading zero on the hour)
  const hm = (ms) => { const [h, m] = timeFmt.format(new Date(ms)).split(':').map(Number); return `${h} h ${String(m).padStart(2, '0')}`; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function sinceLine(visitAt, now) {
    const v = at(visitAt);
    if (Number.isNaN(v)) return 'Ce qui est arrivé ces 24 dernières heures';
    const today = dayOf(msOf(now));
    const day = dayOf(v);
    if (day === today) return `Depuis ta visite de ${hm(v)}`;
    if (day === CapUI.addDays(today, -1)) return `Depuis ta visite d'hier, ${hm(v)}`;
    return `Depuis ta visite du ${CapUI.fmtLong(day)}, ${hm(v)}`;
  }
  const scoreText = (a) => (typeof a.score === 'number' && Number.isFinite(a.score) ? CapUI.fmtNum(a.score) : '');

  function offerHtml(a, i) {
    const { esc } = CapUI;
    const meta = txt(a.commune);
    const s = scoreText(a);
    return `<li data-m-offer="${esc(a.num)}" style="--i:${i}"><button type="button" class="m-card" data-open="${esc(a.num)}">
      <span class="m-main"><strong class="m-co">${esc(CapUI.companyLabel(a))}</strong>${txt(a.role) ? `<span class="m-role">${esc(txt(a.role))}</span>` : ''}${meta ? `<span class="m-meta">${esc(meta)}</span>` : ''}</span>
      <span class="m-side"><span class="m-badge">Nouvelle</span>${s ? `<strong class="m-score" aria-label="note ${esc(s)}">${esc(s)}</strong>` : ''}</span></button></li>`;
  }
  function replyHtml(r, i) {
    const { esc } = CapUI;
    const what = r.kind === 'proposal'
      ? `${esc(CapUI.statusLabel(r.from_status))} → ${esc(CapUI.statusLabel(r.to_status))}`
      : 'Nouvel e-mail';
    const when = Number.isNaN(r.t) ? '' : CapUI.fmtStamp(new Date(r.t).toISOString());
    const sub = [r.from ? `E-mail de ${r.from}` : '', when].filter(Boolean).join(', ');
    return `<li data-m-reply style="--i:${i}" class="m-card m-reply"><span class="m-dot" aria-hidden="true"></span>
      <span class="m-main"><span><strong class="m-co">${esc(r.company || 'Entreprise non précisée')}</strong> · ${what}</span>${r.subject ? `<span class="m-role">${esc(r.subject)}</span>` : ''}${sub ? `<span class="m-meta">${esc(sub)}</span>` : ''}</span></li>`;
  }
  function checkHtml(x, i) {
    const { esc } = CapUI;
    const a = x.app;
    return `<li data-m-check style="--i:${i}"><button type="button" class="m-card" data-open="${esc(a.num)}">
      <span class="m-main"><strong class="m-co">${esc(CapUI.companyLabel(a))}</strong>${txt(a.role) ? `<span class="m-role">${esc(txt(a.role))}</span>` : ''}${x.raison ? `<span class="m-question">${esc(x.raison)}</span>` : ''}</span></button></li>`;
  }
  function outHtml(e, i) {
    const { esc } = CapUI;
    const title = [e.company, e.role].filter(Boolean).join(' · ');
    return `<li data-m-out style="--i:${i}" class="m-out"><span class="m-out-title">${esc(title)}</span>${e.raison ? `<span class="m-why">${esc(e.raison)}</span>` : ''}</li>`;
  }
  const moreHtml = (more) => (more > 0 ? `<p class="m-more">et ${CapUI.esc(CapUI.fmtNum(more))} ${more > 1 ? 'autres' : 'autre'}</p>` : '');
  function group(id, title, delay, rows, extra = '') {
    return `<section class="m-group m-${id}" style="--d:${delay}ms" aria-labelledby="m-${id}-t"><h2 id="m-${id}-t">${title}</h2><ul class="m-list">${rows}</ul>${extra}</section>`;
  }

  // The groups in the order of the spec, each with the delay its animation starts at; returns {html, total}.
  function build(state, it, visitAt, now) {
    const { esc } = CapUI;
    const snap = state.snapshot;
    const first = snap.profile && typeof snap.profile.first_name === 'string' ? snap.profile.first_name.trim() : '';
    let d = 150;
    const parts = [];
    const next = (n, step = STEP_MS) => { const start = d; d += Math.max(1, n) * step + 120; return start; };
    if (it.offres.length) {
      const shown = it.offres.slice(0, MAX_SHOWN);
      parts.push(group('offres', 'Nouvelles offres, par note', next(shown.length), shown.map(offerHtml).join(''), moreHtml(it.offres.length - shown.length)));
    }
    if (it.reponses.length) parts.push(group('reponses', 'Réponses reçues', next(it.reponses.length), it.reponses.map(replyHtml).join('')));
    if (it.verifier.length) parts.push(group('verifier', 'À vérifier', next(it.verifier.length), it.verifier.map(checkHtml).join('')));
    let end = d + RISE_MS;
    if (it.ecartees.length) {
      // « Écartées »: by the routine's sort, or by the candidate (« Écartée par toi »)
      const shown = it.ecartees.slice(0, MAX_SHOWN);
      const start = next(shown.length);
      parts.push(group('ecartees', 'Écartées', start, shown.map(outHtml).join(''), moreHtml(it.ecartees.length - shown.length)));
      end = start + (shown.length - 1) * STEP_MS + OUT_MS;
    }
    const html = `<header class="m-head"><p class="m-date">${esc(cap(CapUI.fmtLong(dayOf(msOf(now)))))}</p>
      <h1 id="h-matin">${esc(first ? `Bonjour ${first}` : 'Bonjour')}</h1><p class="m-since">${esc(sinceLine(visitAt, now))}</p></header>
      ${parts.join('')}
      <div class="m-actions"><button type="button" class="btn btn-acc m-go" data-m-leave>Voir mon tableau de bord</button>
        <button type="button" class="btn btn-soft m-replay" data-m-replay><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg><span>Revoir</span></button></div>`;
    return { html, total: Math.max(end, d) };
  }

  // Plays the opening sequence once (nothing under reduced motion): the class is removed when it is over, so no
  // finished animation stays attached.
  function play(root) {
    clearTimeout(root.__capMatin);
    root.classList.remove('is-playing');
    if (CapUI.reduced()) return;
    void root.offsetWidth; // restart the CSS animations
    root.classList.add('is-playing');
    root.__capMatin = setTimeout(() => root.classList.remove('is-playing'), (Number(root.dataset.total) || 2000) + 100);
  }

  // Draws the screen for the visit and the moment it was opened for. `opts.play`: start the animation (first draw).
  // A later draw with other items (a new snapshot, Outlook answering) shows them at once, without replaying.
  // Returns false, drawing nothing, when every group is empty (a live update took the last item away).
  function render(root, state, opts) {
    const { visitAt = null, now = Date.now() } = opts || {};
    const it = items(state, visitAt, now);
    if (!any(it)) return false;
    const { html, total } = build(state, it, visitAt, now);
    if (root.dataset.sig !== html) {
      root.innerHTML = html;
      root.dataset.sig = html;
      root.dataset.total = String(total);
      root.dataset.view = 'matin';
      if (!(opts && opts.play)) { clearTimeout(root.__capMatin); root.classList.remove('is-playing'); }
    }
    if (opts && opts.play) play(root);
    return true;
  }

  globalThis.CapMatin = { items, shouldShow, render, replay: play, sinceLine };
})();
