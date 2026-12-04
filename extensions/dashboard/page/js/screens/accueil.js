/* Accueil (dashboard). In this order, each block left out when it has nothing to show:
 * 1. the freshness line (« Mis à jour aujourd'hui à 7 h 12 », from snapshot.routine.at) and the orange banner
 *    (role=status) when the routine has not run today past its hour + 2 h, or noted failures;
 * 2. four figures: À décider (→ Offres, chip « À décider »), Envoyées, Réponses, Refus (→ Suivi);
 * 3. the replies bar: what was sent, split into no reply, ongoing, refusal, offer, with its legend;
 * 4. « Aujourd'hui »: « À relire » (ready dossiers to read, oldest posting first), « À envoyer » (validated dossiers),
 *    « Relances » (follow-up texts to copy), « À confirmer » (status proposals), « Réponses à traiter », « Entretiens
 *    à venir » (Outlook, next 14 days), « À vérifier ({n}) » (→ Offres);
 * 5. « Les plus intéressantes »: the 3 best kept offers not sent yet.
 * A row opens the offer's sheet. Classic script. */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Rien à afficher pour l\'instant', 'La première synchronisation n\'a pas encore eu lieu. Ouvrez une session career-ops : Claude enverra vos données ici.'];
  const PROPOSAL_ID = /^p-[0-9a-f]{16}$/;
  const HORIZON_DAYS = 14; // the calendar watch covers the next 14 days
  const READY_WARN_DAYS = 3; // « prêt depuis N jours » turns orange beyond this
  const BANNER_MARGIN_MIN = 120; // the banner shows from the routine's hour + 2 h
  const DEFAULT_HOUR = '07:00';
  const TOP_N = 3;
  const { isObj, txt, dossierOf, validationOf, expectedOf, parisDay } = CapUI.rowParts;
  const dismissed = new Set(); // proposals confirmed or ignored here, hidden before the handled/ listener delivers
  const shown = { followTexts: [], proposals: new Map() }; // what the last paint shows, for the click handlers

  // ---- the four figures and the replies bar (defined here from the brief, not from CapUI.SENT or app.js's set) ----
  const SENT = new Set(['Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired']); // « Envoyées » (Rejected apart)
  const REPLIED = new Set(['Responded', 'Assessment', 'Interview', 'Offer']); // « Réponses »
  const BAR = [ // the parts of the bar, in order: [key, legend, statuses]
    ['attente', 'Sans réponse', new Set(['Speculative', 'Applied'])],
    ['cours', 'En cours', new Set(['Responded', 'Assessment', 'Interview'])],
    ['refus', 'Refus', new Set(['Rejected'])],
    ['offre', 'Offre', new Set(['Offer', 'Hired'])],
  ];
  // The effective verdict (the export already folds in the candidate's choice); null without a sort.
  const verdictOf = (a) => (isObj(a.tri) && typeof a.tri.verdict === 'string' ? a.tri.verdict : null);
  const kept = (a, st) => st === 'Evaluated' && (verdictOf(a) === null || verdictOf(a) === 'garde');
  const validated = (a) => { const d = dossierOf(a); return !!(d && validationOf(a.num, d).on); };

  function figures(apps) {
    const f = { decider: 0, envoyees: 0, reponses: 0, refus: 0, verifier: 0, bar: BAR.map(() => 0), top: [] };
    for (const a of apps) {
      if (!isObj(a) || !Number.isInteger(a.num)) continue;
      const st = expectedOf(a);
      if (kept(a, st)) { f.top.push(a); if (!validated(a)) f.decider++; }
      if (st === 'Evaluated' && verdictOf(a) === 'a_verifier') f.verifier++;
      if (SENT.has(st)) f.envoyees++;
      if (REPLIED.has(st)) f.reponses++;
      if (st === 'Rejected') f.refus++;
      BAR.forEach(([, , set], i) => { if (set.has(st)) f.bar[i]++; });
    }
    const score = (a) => (typeof a.score === 'number' && Number.isFinite(a.score) ? a.score : -Infinity);
    f.top = f.top.sort((x, y) => (score(y) - score(x)) || (x.num - y.num)).slice(0, TOP_N);
    f.sent = f.envoyees + f.refus; // anything sent at all, refused ones included
    return f;
  }

  // ---- freshness and banner (snapshot.routine = {at, echecs, heure}; absent in an older export) ----
  const hmFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const hmOf = (ms) => hmFmt.format(new Date(ms)).split(':').map(Number);
  const hm = (ms) => { const [h, m] = hmOf(ms); return `${h} h ${String(m).padStart(2, '0')}`; };
  const minutesOf = (hhmm) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

  function routineInfo(snap, now) {
    const r = snap.routine;
    if (!isObj(r) || typeof r.at !== 'string') return null;
    const t = Date.parse(r.at);
    if (Number.isNaN(t)) return null; // never ran (at: null) or malformed: nothing to say
    const today = CapUI.today();
    const day = parisDay.format(new Date(t));
    const yesterday = CapUI.addDays(today, -1);
    const when = day === today ? 'aujourd\'hui' : day === yesterday ? 'hier' : `le ${CapUI.fmtDay(day)}`;
    const lines = [];
    const due = (minutesOf(r.heure) ?? minutesOf(DEFAULT_HOUR)) + BANNER_MARGIN_MIN;
    const [h, m] = hmOf(now);
    if (day < today && h * 60 + m >= due) lines.push('La routine de ce matin n\'a pas tourné');
    const run = day === today ? 'de ce matin' : day === yesterday ? 'd\'hier' : `du ${CapUI.fmtDay(day)}`;
    for (const e of Array.isArray(r.echecs) ? r.echecs : []) {
      if (!isObj(e) || !txt(e.etape)) continue;
      lines.push(`La routine ${run} a échoué : ${txt(e.etape)}${txt(e.cause) ? `, ${txt(e.cause)}` : ''}`);
    }
    return { fresh: `Mis à jour ${when} à ${hm(t)}`, lines };
  }

  // CapOutlook resolves the {dateTime, timeZone} wall-clock pair into startMs and day.
  function eventStart(e) {
    if (e && Number.isFinite(e.startMs)) return e.startMs;
    const t = Date.parse(e && e.start && typeof e.start.dateTime === 'string' ? e.start.dateTime : '');
    return Number.isNaN(t) ? null : t;
  }

  // Age in days of the posting, whatever its basis (publiee or vue), for the sort; null when unknown, malformed or in the future.
  function postedAge(a) {
    const p = a && a.posted;
    if (!isObj(p) || !CapUI.isoDay(p.on)) return null;
    const n = CapUI.daysBetween(p.on, CapUI.today());
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  // Days since the dossier was prepared (Paris days), or null when its date is unknown or in the future.
  function readyAge(d) {
    if (!d.prepared_at) return null;
    const n = CapUI.daysBetween(parisDay.format(new Date(Date.parse(d.prepared_at))), CapUI.today());
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  // The ready dossiers of applications that are neither sent nor closed, without a retouche asked for (in the snapshot,
  // or a request still pending): {a, d} pairs, d being the normalised dossier.
  function readyDossiers(apps, pending) {
    const retouche = new Set((Array.isArray(pending) ? pending : []).filter((p) => p.type === 'retouche' && p.state === 'pending').map((p) => p.ref));
    const out = [];
    for (const a of apps) {
      if (!isObj(a) || !Number.isInteger(a.num)) continue;
      const d = dossierOf(a);
      if (!d || d.state !== 'pret' || d.retouche_pending || retouche.has(a.num)) continue;
      const st = expectedOf(a);
      if (CapUI.isoDay(a.applied_on) || CapUI.SENT.has(st) || CapUI.CLOSED.has(st)) continue;
      out.push({ a, d, st, v: validationOf(a.num, d) });
    }
    return out;
  }

  // « À relire »: ready dossiers of Evaluated applications the candidate has not validated; the oldest posting first,
  // an unknown age after the others, then the dossier ready for longest.
  function toReview(ready) {
    const at = (x) => { const t = Date.parse(x.d.prepared_at); return Number.isNaN(t) ? Infinity : t; };
    const age = (x) => { const n = postedAge(x.a); return n === null ? -1 : n; };
    return ready.filter((x) => x.st === 'Evaluated' && !x.v.on)
      .sort((x, y) => (age(y) - age(x)) || (at(x) - at(y)) || x.a.num - y.a.num);
  }

  // « À envoyer »: the validated ones, oldest validation first (the order « postule » follows; an unknown date after them).
  function toSend(ready) {
    const val = (x) => { const t = x.v.at ? Date.parse(x.v.at) : NaN; return Number.isNaN(t) ? Number.MAX_VALUE : t; };
    const at = (x) => { const t = Date.parse(x.d.prepared_at); return Number.isNaN(t) ? Infinity : t; };
    return ready.filter((x) => x.v.on).sort((x, y) => (val(x) - val(y)) || (at(x) - at(y)) || x.a.num - y.a.num);
  }

  // « À confirmer »: the well-formed proposals not handled yet, whose target is not already the expected status.
  function toConfirm(snap) {
    const handled = globalThis.CapData ? CapData.handledIds() : new Set();
    const seen = new Set();
    return (Array.isArray(snap.proposals) ? snap.proposals : []).filter((p) => {
      if (!isObj(p) || typeof p.id !== 'string' || !PROPOSAL_ID.test(p.id) || seen.has(p.id)) return false;
      if (!Number.isInteger(p.ref) || p.ref < 1 || !CapUI.STATUSES.includes(p.to_status) || !isObj(p.evidence)) return false;
      seen.add(p.id);
      if (handled.has(p.id) || dismissed.has(p.id)) return false;
      const st = (globalThis.CapData && CapData.expectedStatus(p.ref)) || null;
      return st != null && st !== p.to_status; // unknown row: nothing to confirm
    });
  }

  const statusChip = (s) => `<span class="status s-${CapUI.tone(s)}">${CapUI.esc(CapUI.statusLabel(s))}</span>`;


  function rowHtml(x, attr, icon, extra) {
    const { esc } = CapUI;
    const a = x.a;
    return `<li class="todo-item" ${attr}="${esc(a.num)}"><span class="todo-ico">${icon}</span>
      <button type="button" class="todo-link" data-open="${esc(a.num)}"><span><strong>${esc(CapUI.companyLabel(a))}</strong></span>
        <span class="todo-sub">${esc(txt(a.role))}</span>${extra}</button></li>`;
  }

  function section(id, title, rows, note = '') {
    return `<section class="card glass rise" style="--i:1" id="${id}" aria-labelledby="${id}-title"><h3 id="${id}-title" class="card-title">${title}</h3>${note}
      <ul class="todo-list">${rows}</ul></section>`;
  }

  function reviewHtml(list) {
    const rows = list.map((x) => {
      const n = readyAge(x.d);
      const ready = n === null ? '' : `<span class="badge ${n > READY_WARN_DAYS ? 'badge-warn' : 'badge-pending'} ready-badge">${n === 0 ? 'prêt aujourd\'hui' : `prêt depuis ${n} ${n === 1 ? 'jour' : 'jours'}`}</span>`;
      const letter = x.d.letter_state === 'a_completer' ? '<span class="send-note">lettre à compléter</span>' : '';
      return rowHtml(x, 'data-review', CapUI.ICON.case, `<span class="row-badges">${CapUI.ageBadge(x.a)}${ready}</span>${letter}`);
    }).join('');
    return section('to-review', 'À relire', rows);
  }

  function sendHtml(list) {
    const rows = list.map((x) => {
      const letter = x.d.letter_state === 'a_completer' ? '<span class="send-note">lettre à compléter</span>' : '';
      const t = x.v.at ? Date.parse(x.v.at) : NaN;
      const when = Number.isNaN(t) ? '' : `<span class="todo-sub">validé le ${CapUI.esc(CapUI.fmtDay(parisDay.format(new Date(t))))}</span>`;
      return rowHtml(x, 'data-send', CapUI.ICON.send, `${when}${letter}`);
    }).join('');
    return section('to-send', 'À envoyer', rows);
  }

  function confirmHtml(list, apps) {
    const { esc } = CapUI;
    const byNum = new Map(apps.filter(isObj).map((a) => [a.num, a]));
    const rows = list.map((p) => {
      const app = byNum.get(p.ref);
      const company = app && (txt(p.company) === '?' || !txt(p.company)) ? CapUI.companyLabel(app) : txt(p.company) || 'Entreprise non précisée';
      const from = CapUI.STATUSES.includes(p.from_status) ? p.from_status : app && app.status;
      const ev = p.evidence;
      const date = CapUI.isoDay(ev.date) ? CapUI.fmtDay(ev.date) : CapUI.fmtStamp(ev.date);
      const meta = [txt(ev.from), date === '—' ? '' : date].filter(Boolean).map(esc).join(' · ');
      return `<li class="prop" data-proposal="${esc(p.id)}">
        <p class="prop-head"><strong class="prop-co">${esc(company)}</strong>
          <span class="prop-move">${from ? statusChip(from) : ''}<span class="prop-arrow">→</span>${statusChip(p.to_status)}</span></p>
        <div class="prop-proof">${meta ? `<p class="prop-meta">${meta}</p>` : ''}${txt(ev.subject) ? `<p class="prop-subj">${esc(txt(ev.subject))}</p>` : ''}${txt(ev.excerpt) ? `<p class="prop-excerpt">${esc(txt(ev.excerpt))}</p>` : ''}</div>
        <div class="req-row prop-actions"><button type="button" class="btn btn-acc" id="confirm-${esc(p.id)}" data-confirm>Confirmer</button>
          <button type="button" class="btn btn-soft" id="ignore-${esc(p.id)}" data-ignore>Ignorer</button></div>
        <p class="req-err" role="alert" hidden></p></li>`;
    }).join('');
    return `<section class="card glass rise" style="--i:6" id="to-confirm" aria-labelledby="to-confirm-title"><h3 id="to-confirm-title" class="card-title">À confirmer</h3>
      <p class="card-note">Statuts proposés d'après vos e-mails. Confirmer crée une demande que Claude appliquera.</p>
      <ul class="prop-list">${rows}</ul></section>`;
  }


  function followHtml(snap) {
    const { esc } = CapUI;
    const texts = [];
    const rows = [];
    for (const f of Array.isArray(snap.followups_due) ? snap.followups_due : []) {
      if (!isObj(f) || !Number.isInteger(f.num)) continue;
      // the follow-up text to copy, when the Suivi wrote one: shown as is (line breaks kept), copied from the data
      const text = typeof f.text === 'string' ? CapUI.plainText(f.text) : '';
      const app = (Array.isArray(snap.apps) ? snap.apps : []).find((x) => isObj(x) && x.num === f.num);
      const copy = text ? `<div class="followup-box"><p class="msg-text followup-text">${esc(text)}</p>
        <div class="req-row"><button type="button" class="btn btn-soft followup-copy" data-copy="${texts.length}">${CapUI.ICON.copy}<span>Copier</span></button></div>
        <p class="req-err" role="alert" hidden></p></div>` : '';
      if (text) texts.push(text);
      rows.push(`<li class="todo-item${text ? ' todo-follow' : ''}" data-followup><span class="todo-ico">${CapUI.ICON.clock}</span>
        <button type="button" class="todo-link" data-open="${esc(f.num)}"><span>Relancer <strong>${esc(app ? CapUI.companyLabel(app) : f.company)}</strong></span><span class="todo-sub">${esc(f.role)}</span></button>
        <span class="badge ${f.urgency === 'urgent' ? 'badge-acc' : 'badge-warn'}">${f.urgency === 'urgent' ? 'Urgent' : 'En retard'}</span>${copy}</li>`);
    }
    shown.followTexts = texts;
    return rows.length ? section('followups', 'Relances', rows.join('')) : '';
  }

  // « Entretiens à venir »: the Outlook events of the next 14 days (today included), soonest first.
  function upcoming(ctx, today) {
    const o = ctx.outlook;
    const cal = o && (o.calendar || o);
    if (!cal || cal.status !== 'ok' || !Array.isArray(o.events)) return [];
    const last = CapUI.addDays(today, HORIZON_DAYS);
    return o.events.map((e) => ({ e, t: eventStart(e) }))
      .filter((x) => isObj(x.e) && x.t !== null)
      .map((x) => ({ ...x, day: CapUI.isoDay(x.e.day) || parisDay.format(new Date(x.t)) }))
      .filter((x) => x.day >= today && x.day <= last)
      .sort((a, b) => a.t - b.t);
  }

  // « Réponses à traiter »: the unhandled messages of the mail watch, only while mail is readable.
  function unhandled(ctx) {
    const o = ctx.outlook;
    const mail = o && (o.mail || o);
    if (!mail || mail.status !== 'ok' || !Array.isArray(o.messages)) return 0;
    return o.messages.filter((m) => m && !m.handled).length;
  }

  function handleHtml(n) {
    return `<section class="card glass rise" style="--i:1" id="to-handle" aria-labelledby="to-handle-title"><h3 id="to-handle-title" class="card-title">Réponses à traiter</h3>
      <ul class="todo-list"><li class="todo-item"><span class="todo-ico">${CapUI.ICON.chat}</span><a href="#messages"><span data-count="messages">${CapUI.esc(n)}</span> ${n > 1 ? 'messages' : 'message'} à traiter</a></li></ul></section>`;
  }

  function interviewsHtml(list) {
    const { esc } = CapUI;
    const rows = list.map(({ e, day }) => {
      const href = CapUI.safeHref(e.webLink);
      const time = e.time ? `${e.time}${e.endTime ? ` – ${e.endTime}` : ''}` : 'Toute la journée';
      const sub = [e.company, e.location].filter((v) => typeof v === 'string' && v).map(esc).join(' · ');
      return `<li class="todo-item" data-interview><span class="todo-ico">${CapUI.ICON.users}</span>
        <div class="todo-link todo-static"><span><strong>${esc(e.subject || 'Entretien')}</strong></span>
          <span class="todo-sub">${esc(CapUI.fmtLong(day))} · <span class="nowrap">${esc(time)}</span>${e.zone ? ` ${esc(e.zone)}` : ''}</span>${sub ? `<span class="todo-sub">${sub}</span>` : ''}</div>
        ${href ? `<a class="btn btn-soft" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Ouvrir dans Outlook</span></a>` : ''}</li>`;
    }).join('');
    return section('interviews', 'Entretiens à venir', rows);
  }

  // Quiet lines under the sections: the calendar that cannot be read (its reason, as CapOutlook words it), a stale
  // calendar, requests waiting for the next synchronisation.
  function notesHtml(ctx, state) {
    const { esc } = CapUI;
    const out = [];
    const o = ctx.outlook;
    if (o) {
      const cal = o.calendar || o;
      if (cal.status === 'error' || cal.status === 'unavailable') out.push(`<p class="todo-quiet" data-outlook-note="calendar">${esc(cal.reason || 'Outlook indisponible pour l\'instant')}</p>`);
      else if (o.stale) out.push('<p class="todo-quiet">Outlook : peut-être pas à jour</p>');
    }
    const waiting = state.pending.filter((p) => p.state === 'pending').length;
    if (waiting) out.push(`<p class="todo-quiet">${esc(CapUI.plural(waiting, 'demande', 'demandes'))} en attente de synchronisation</p>`);
    return out.join('');
  }

  function calSig(o) {
    if (!o) return null;
    const c = o.calendar || o;
    return [c.status, c.reason, o.stale, (o.events || []).map((e) => [e && e.subject, e && e.startMs])];
  }

  function render(root, state, ctx = {}) {
    const snap = state && state.snapshot;
    if (!CapUI.gate(root, state, EMPTY)) return;
    const today = CapUI.today();
    const apps = Array.isArray(snap.apps) ? snap.apps : [];
    // the lists also depend on the handled/ store and on requests written here (CapData), not only on `state`
    const ready = readyDossiers(apps, state.pending);
    const lists = { review: toReview(ready), send: toSend(ready), confirm: toConfirm(snap), unhandled: unhandled(ctx), events: upcoming(ctx, today) };
    const figs = figures(apps);
    const routine = routineInfo(snap, Date.now());
    const sig = JSON.stringify([snap.generation, state.pending.map((p) => p.id + p.state), calSig(ctx.outlook), today, state.stale, routine,
      lists.review.map((x) => [x.a.num, readyAge(x.d), postedAge(x.a)]), lists.send.map((x) => [x.a.num, x.v.on, x.v.at]), lists.confirm.map((p) => p.id), lists.unhandled, lists.events.map((x) => x.e.id || x.t),
      { ...figs, top: figs.top.map((a) => a.num) }]);
    CapUI.rebuild(root, 'accueil', sig, () => paint(root, state, ctx, lists, figs, routine));
  }

  function freshHtml(routine) {
    const { esc } = CapUI;
    if (!routine) return '';
    const banner = routine.lines.length
      ? `<div class="home-banner" id="routine-banner" role="status"><span class="home-banner-ico" aria-hidden="true">!</span><div>${routine.lines.map((l) => `<p>${esc(l)}</p>`).join('')}</div></div>`
      : '';
    return `<p class="home-fresh" id="fresh">${esc(routine.fresh)}</p>${banner}`;
  }

  // Each figure opens its list: À décider → Offres on the « À décider » chip; the three others → Suivi, with the filter
  // asked for in CapUI.intent.suiviFilter (read by Suivi once it has filters).
  function figuresHtml(f) {
    const { esc } = CapUI;
    const tile = (k, n, label, href) => `<a class="card glass fig fig-${k}" href="${href}" data-fig="${k}"><span class="fig-n">${esc(n)}</span><span class="fig-l">${label}</span></a>`;
    const tiles = [
      f.decider ? tile('decider', f.decider, 'à décider', '#offres') : '',
      f.sent ? tile('envoyees', f.envoyees, f.envoyees > 1 ? 'envoyées' : 'envoyée', '#suivi') : '',
      f.sent ? tile('reponses', f.reponses, f.reponses > 1 ? 'réponses' : 'réponse', '#suivi') : '',
      f.sent ? tile('refus', f.refus, 'refus', '#suivi') : '',
    ].filter(Boolean);
    return tiles.length ? `<nav class="figs" id="figures" aria-label="En chiffres">${tiles.join('')}</nav>` : '';
  }

  function barHtml(f) {
    const { esc } = CapUI;
    if (!f.sent) return '';
    const parts = BAR.map(([k, label], i) => ({ k, label, n: f.bar[i] })).filter((p) => p.n > 0);
    // no total in the title: it would read against the Envoyées figure (Rejected apart); the legend carries the counts
    const title = f.sent > 1 ? 'Réponses à tes candidatures' : 'Réponses à ta candidature';
    const said = parts.map((p) => `${p.label} ${p.n}`).join(', ');
    return `<section class="card glass rbar-card" id="replies-bar" aria-labelledby="replies-bar-title"><h2 id="replies-bar-title" class="card-title">${title}</h2>
      <div class="rbar" role="img" aria-label="${esc(said)}">${parts.map((p) => `<span class="rbar-seg rbar-${p.k}" data-part="${p.k}" style="flex-grow:${p.n}"></span>`).join('')}</div>
      <ul class="rbar-legend">${parts.map((p) => `<li><span class="rbar-dot rbar-${p.k}" aria-hidden="true"></span>${p.label} <strong>${esc(p.n)}</strong></li>`).join('')}</ul></section>`;
  }

  function checkHtml(n) {
    return `<div class="card glass" id="to-check"><ul class="todo-list todo-flush"><li class="todo-item"><span class="todo-ico">${CapUI.ICON.gap}</span><a href="#offres" class="todo-go">À vérifier (${CapUI.esc(n)})<span class="todo-chev" aria-hidden="true">›</span></a></li></ul></div>`;
  }

  function topHtml(list) {
    const { esc } = CapUI;
    if (!list.length) return '';
    const rows = list.map((a) => {
      const sub = [txt(a.role), txt(a.commune)].filter(Boolean).map(esc).join(' · ');
      const s = typeof a.score === 'number' && Number.isFinite(a.score) ? CapUI.fmtNum(a.score) : '';
      return `<li class="todo-item"><button type="button" class="todo-link top-row" data-open="${esc(a.num)}"><span class="top-main"><strong>${esc(CapUI.companyLabel(a))}</strong>${sub ? `<span class="todo-sub">${sub}</span>` : ''}</span>${s ? `<strong class="top-score" aria-label="note ${esc(s)}">${esc(s)}</strong>` : ''}</button></li>`;
    }).join('');
    return `<section class="card glass" id="top-offers" aria-labelledby="top-offers-title"><h2 id="top-offers-title" class="card-title">Les plus intéressantes</h2><ul class="todo-list">${rows}</ul></section>`;
  }

  function paint(root, state, ctx, lists, figs, routine) {
    const { esc } = CapUI;
    const snap = state.snapshot;
    const follow = followHtml(snap);
    const today = [lists.review.length ? reviewHtml(lists.review) : '', lists.send.length ? sendHtml(lists.send) : '', follow,
      lists.confirm.length ? confirmHtml(lists.confirm, Array.isArray(snap.apps) ? snap.apps : []) : '', lists.unhandled ? handleHtml(lists.unhandled) : '', lists.events.length ? interviewsHtml(lists.events) : '',
      figs.verifier ? checkHtml(figs.verifier) : ''].filter(Boolean);
    const sync = `Synchronisé le ${CapUI.fmtStamp(state.synced_at)}${state.stale ? ' · peut-être pas à jour' : ''}`;
    root.innerHTML = `<div class="home">
      ${freshHtml(routine)}
      ${figuresHtml(figs)}
      ${barHtml(figs)}
      ${today.length ? `<section class="home-today" id="today" aria-labelledby="today-title"><h2 id="today-title" class="home-h">Aujourd'hui</h2>${today.join('')}</section>` : ''}
      ${topHtml(figs.top)}
      ${notesHtml(ctx, state)}
      <p id="sync-note" class="sync${state.stale ? ' is-stale' : ''}">${esc(sync)}</p>
    </div>`;
    shown.proposals = new Map(lists.confirm.map((p) => [p.id, p]));
  }

  const showErr = (box, msg) => { const e = box.querySelector('.req-err'); e.textContent = msg; e.hidden = !msg; };

  async function copyFollowup(btn) {
    const box = btn.closest('.followup-box');
    const text = shown.followTexts[Number(btn.dataset.copy)];
    if (!box || text == null) return;
    showErr(box, '');
    if (await CapUI.copyText(text, box.querySelector('.followup-text'))) CapUI.toast('Texte de relance copié.');
    else showErr(box, CapUI.COPY_FAILED);
  }

  // « Confirmer »: a status request, then the proposal is marked handled. « Ignorer »: only marked handled.
  async function settleProposal(root, li, confirm) {
    const p = shown.proposals.get(li.dataset.proposal);
    if (!p || li.dataset.busy) return;
    li.dataset.busy = '1';
    const buttons = li.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    showErr(li, '');
    try {
      if (confirm) {
        await CapData.requestStatus(p.ref, p.to_status);
        dismissed.add(p.id); // the request is written: the proposal is done even if marking it fails below
      }
      await CapData.markHandled(p.id);
      dismissed.add(p.id);
    } catch (err) {
      if (!dismissed.has(p.id)) {
        delete li.dataset.busy;
        buttons.forEach((b) => { b.disabled = false; });
        showErr(li, (err && err.message) || 'La demande n\'a pas pu être enregistrée.');
        return;
      }
    }
    const sec = li.closest('#to-confirm');
    li.remove();
    if (sec && !sec.querySelector('[data-proposal]')) sec.remove();
    const today = root.querySelector('#today');
    if (today && !today.querySelector('.card')) today.remove(); // never a title over nothing
    const next = root.querySelector('#to-confirm [data-confirm]');
    if (next && (!document.activeElement || document.activeElement === document.body)) next.focus();
  }

  // one delegated listener per root
  function bind(root) {
    if (root.__capAccueil) return;
    root.__capAccueil = true;
    root.addEventListener('click', (e) => {
      const copy = e.target.closest('[data-copy]');
      if (copy) { copyFollowup(copy); return; }
      const act = e.target.closest('[data-confirm], [data-ignore]');
      if (act) { const li = act.closest('[data-proposal]'); if (li) settleProposal(root, li, act.hasAttribute('data-confirm')); return; }
      const fig = e.target.closest('[data-fig]');
      if (fig) {
        if (fig.dataset.fig === 'decider') CapUI.intent.offerChip = 'decider';
        else CapUI.intent.suiviFilter = fig.dataset.fig; // 'envoyees' | 'reponses' | 'refus', for Suivi's filters
        return; // the link itself changes the hash
      }
      const b = e.target.closest('[data-open]');
      if (!b) return;
      const n = parseInt(b.dataset.open, 10);
      if (Number.isInteger(n) && globalThis.CapApp) CapApp.openApp(n);
    });
  }

  Screens.accueil = { render(root, state, ctx) { bind(root); render(root, state, ctx); } };
})();
