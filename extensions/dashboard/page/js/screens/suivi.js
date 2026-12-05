/* Suivi: one card per sent application (CapUI.inSuivi: Speculative to Hired, and Rejected, pending requests counted),
 * the most recent sending first. A card, each line left out when it has nothing to show:
 * 1. company, role, status; « envoyée le {jour} · il y a {n} jours » (applied_on);
 * 2. the recruiter (the dossier's contact, text only: the sheet has its links);
 * 3. « Dernières nouvelles »: the 2 latest Outlook e-mails matched to the company (sender, date, subject, a link), then
 *    the status proposals still to confirm (CapUI.proposals, the same Confirmer / Ignorer as Accueil);
 * 4. « Prochaine relance »: the date, and when it is due the text to copy and « J'ai relancé » (a relance request);
 * 5. the next interview (Outlook calendar, the source of Accueil's « Entretiens à venir »).
 * Filters: Toutes, En attente, Entretien, Refus, each hidden when empty, and none when no filter would narrow the list.
 * A tap on a card opens the sheet. Outlook is read-only; when it cannot be read the e-mail lines are absent and one line
 * above the cards says why (with « Autoriser Outlook » when a click may grant access). Classic script. */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Rien à afficher pour l\'instant', 'La première synchronisation n\'a pas encore eu lieu. Ouvrez une session career-ops : Claude enverra vos données ici.'];
  const MAILS = 2; // e-mails per card
  const HORIZON_DAYS = 14; // the calendar watch covers the next 14 days
  const FILTERS = [ // [key, label, statuses]; Hired is under none of them (it shows under « Toutes »)
    ['attente', 'En attente', new Set(['Applied', 'Speculative', 'Responded'])],
    ['entretien', 'Entretien', new Set(['Assessment', 'Interview', 'Offer'])],
    ['refus', 'Refus', new Set(['Rejected'])],
  ];
  const FOLLOW_ROW = new Set(['Applied', 'Responded', 'Assessment', 'Interview']); // a follow-up makes sense (as in the sheet)
  const URGENCY = { overdue: 'en retard', urgent: 'urgente', waiting: 'à venir', cold: 'sans réponse' };
  const RELANCE_DONE = '<p class="req-done relance-done" role="status" tabindex="-1">Relance enregistrée</p>';
  const { isObj, txt, contactOf, expectedOf } = CapUI.rowParts;
  const ui = { filter: null }; // null: every card
  const sending = new Set(); // nums whose relance request is in flight
  const shown = { texts: new Map(), proposals: new Map() }; // what the last paint shows, for the click handlers

  // « envoyée le 24 nov. · il y a 3 jours »; '' without a date.
  function sentLine(a) {
    const on = CapUI.isoDay(a.applied_on);
    if (!on) return '';
    const n = CapUI.daysBetween(on, CapUI.today());
    const ago = !Number.isFinite(n) || n < 0 ? '' : n === 0 ? 'aujourd\'hui' : `il y a ${n} ${n === 1 ? 'jour' : 'jours'}`;
    return `envoyée le ${CapUI.fmtDay(on)}${ago ? ` · ${ago}` : ''}`;
  }

  // The mail section's e-mails by company name, newest first; null while mail cannot be read.
  function mailsByCompany(o) {
    if (!o || !o.mail || o.mail.status !== 'ok' || !Array.isArray(o.messages)) return null;
    const time = (m) => { const t = Date.parse(m.receivedDateTime); return Number.isNaN(t) ? -Infinity : t; };
    const by = new Map();
    for (const m of o.messages) {
      if (!isObj(m) || typeof m.company !== 'string') continue;
      if (!by.has(m.company)) by.set(m.company, []);
      by.get(m.company).push(m);
    }
    for (const list of by.values()) list.sort((x, y) => time(y) - time(x));
    return by;
  }

  // Everything a card shows, as plain data (its JSON is the rebuild signature).
  function model(snap, ctx) {
    const apps = (Array.isArray(snap.apps) ? snap.apps : []).filter((a) => CapUI.inSuivi(a));
    const follows = new Map((Array.isArray(snap.followups_due) ? snap.followups_due : []).filter((f) => isObj(f) && Number.isInteger(f.num)).map((f) => [f.num, f]));
    const props = CapUI.proposals.open(snap);
    const mails = mailsByCompany(ctx.outlook);
    const events = CapUI.upcomingEvents(ctx.outlook, CapUI.today(), HORIZON_DAYS);
    const day = (a) => CapUI.isoDay(a.applied_on) || '';
    apps.sort((x, y) => day(y).localeCompare(day(x)) || y.num - x.num); // no date: after the dated ones
    return apps.map((a) => {
      const st = expectedOf(a);
      const named = typeof a.company === 'string' && a.company !== '?' ? a.company : null; // an agency offer matches nothing
      const c = contactOf(a);
      const f = follows.get(a.num);
      const next = CapUI.isoDay(a.next_followup) || (f && CapUI.isoDay(f.due));
      const urg = URGENCY[f ? f.urgency : a.followup_urgency] || '';
      const ev = named ? events.find((x) => x.e.company === named) : null;
      return {
        num: a.num, co: CapUI.companyLabel(a), role: txt(a.role), st, sent: sentLine(a),
        rec: c && c.name ? [c.name, c.title].filter(Boolean).join(' · ') : '',
        mails: (named && mails && mails.get(named) || []).slice(0, MAILS).map((m) => {
          const at = CapUI.fmtStamp(m.receivedDateTime);
          return { who: m.senderName || m.sender || 'Expéditeur inconnu', at: at === '—' ? '' : at, subject: m.subject || '(sans objet)', href: CapUI.safeHref(m.webLink) };
        }),
        props: props.filter((p) => p.ref === a.num),
        follow: FOLLOW_ROW.has(st) && next ? {
          when: [CapUI.fmtDay(next), urg].filter(Boolean).join(' · '),
          text: f && typeof f.text === 'string' ? CapUI.plainText(f.text) : '',
          due: !!f, done: !!CapData.pendingOf(a.num, 'relance'), busy: sending.has(a.num),
        } : null,
        interview: ev ? `${CapUI.fmtLong(ev.day)} · ${ev.e.time ? `${ev.e.time}${ev.e.zone ? ` ${ev.e.zone}` : ''}` : 'toute la journée'}` : '',
        filter: (FILTERS.find(([, , set]) => set.has(st)) || [null])[0],
      };
    });
  }

  function mailHtml(m) {
    const { esc } = CapUI;
    const inner = `<span class="sv-mail-top"><span class="sv-from">${esc(m.who)}</span>${m.at ? `<span class="sv-date nowrap">${esc(m.at)}</span>` : ''}</span>
      <span class="sv-subj">${esc(m.subject)}</span>`;
    return `<li class="sv-mail">${m.href
      ? `<a class="sv-mail-in" href="${esc(m.href)}" target="_blank" rel="noopener noreferrer">${inner}<span class="sv-mail-ico">${CapUI.ICON.link}</span><span class="sr-only">Ouvrir dans Outlook</span></a>`
      : `<div class="sv-mail-in">${inner}</div>`}</li>`;
  }

  function followHtml(c) {
    const { esc } = CapUI;
    const f = c.follow;
    const copy = f.due && f.text ? `<div class="followup-box"><p class="msg-text followup-text">${esc(f.text)}</p>
      <div class="req-row"><button type="button" class="btn btn-soft followup-copy" data-copy="${esc(c.num)}">${CapUI.ICON.copy}<span>Copier</span></button></div></div>` : '';
    const act = !f.due ? '' : f.done ? RELANCE_DONE
      : `<div class="req-row"><button type="button" class="btn btn-acc" data-relance="${esc(c.num)}"${f.busy ? ' disabled' : ''}>J'ai relancé</button></div>`;
    return `<div class="sv-follow"><p class="sv-h">Prochaine relance</p><p class="sv-due">${esc(f.when)}</p>${copy}<div class="sv-act">${act}</div>
      <p class="req-err" role="alert" hidden></p></div>`;
  }

  function cardHtml(c, i, apps) {
    const { esc } = CapUI;
    const news = c.mails.length || c.props.length ? `<div class="sv-news"><p class="sv-h">Dernières nouvelles</p>
      ${c.mails.length ? `<ul class="sv-mails">${c.mails.map(mailHtml).join('')}</ul>` : ''}
      ${c.props.length ? `<ul class="prop-list sv-props">${c.props.map((p) => CapUI.proposals.html(p, apps.get(p.ref), { company: false, ids: false })).join('')}</ul>` : ''}</div>` : '';
    return `<li class="card glass sv-card rise" style="--i:${Math.min(i, 8)}" data-num="${esc(c.num)}"${c.filter ? ` data-f="${c.filter}"` : ''}>
      <button type="button" class="sv-head" data-open="${esc(c.num)}"><span class="sv-top"><span class="sv-co">${esc(c.co)}</span>${CapUI.statusChip(c.st)}</span>
        ${c.role ? `<span class="sv-role">${esc(c.role)}</span>` : ''}${c.sent ? `<span class="sv-sent">${esc(c.sent)}</span>` : ''}</button>
      ${c.rec ? `<p class="sv-line sv-rec"><span class="sv-k">Recruteur</span> <span class="sv-v">${esc(c.rec)}</span></p>` : ''}
      ${news}${c.follow ? followHtml(c) : ''}
      ${c.interview ? `<p class="sv-line sv-int"><span class="sv-k">Entretien</span> <span class="sv-v">${esc(c.interview)}</span></p>` : ''}</li>`;
  }

  // The filters that would narrow the list (a filter holding every card shows the same list as « Toutes »).
  function filterCounts(cards) {
    const counts = FILTERS.map(([k, label]) => ({ k, label, n: cards.filter((c) => c.filter === k).length })).filter((x) => x.n > 0);
    return counts.some((x) => x.n < cards.length) ? counts : [];
  }

  function outlookHtml(o) {
    const { esc } = CapUI;
    const sec = o && o.mail;
    if (!sec) return '';
    if (sec.status === 'error' || sec.status === 'unavailable') {
      const btn = sec.canAuthorize ? `<button type="button" class="btn btn-acc" data-authorize="mail"${sec.authorizing ? ' disabled' : ''}>Autoriser Outlook</button>` : '';
      return `<div class="sv-outlook" data-outlook-note="mail" role="status"><p>${esc(sec.reason || 'Outlook ne répond pas pour l\'instant.')}</p>${btn}</div>`;
    }
    return sec.status === 'ok' && sec.stale ? '<div class="sv-outlook" data-outlook-note="mail" role="status"><p>E-mails Outlook : peut-être pas à jour</p></div>' : '';
  }

  function paint(root, snap, cards, ctx) {
    const { esc } = CapUI;
    const apps = new Map((Array.isArray(snap.apps) ? snap.apps : []).filter(isObj).map((a) => [a.num, a]));
    shown.texts = new Map(cards.filter((c) => c.follow && c.follow.due && c.follow.text).map((c) => [c.num, c.follow.text]));
    shown.proposals = new Map(cards.flatMap((c) => c.props.map((p) => [p.id, p])));
    if (!cards.length) { root.innerHTML = ''; return; } // nothing sent: the tab is hidden (an old link still lands here)
    const counts = filterCounts(cards);
    const chip = (k, label, n) => `<button type="button" class="fchip" data-filter="${k}" aria-pressed="false">${label}<span class="fchip-n">${esc(n)}</span></button>`;
    const chips = counts.length ? `<div class="chips scroll" role="group" aria-label="Filtrer le suivi">${chip('tout', 'Toutes', cards.length)}${counts.map((x) => chip(x.k, x.label, x.n)).join('')}</div>` : '';
    root.innerHTML = `<div class="sv">${outlookHtml(ctx.outlook)}${chips}
      <ul class="sv-list">${cards.map((c, i) => cardHtml(c, i, apps)).join('')}</ul></div>`;
  }

  // The filter is applied in place (no rebuild): a filter no longer offered falls back to every card.
  function applyFilter(root) {
    const chips = [...root.querySelectorAll('[data-filter]')];
    if (!chips.some((b) => b.dataset.filter === ui.filter)) ui.filter = null;
    for (const b of chips) b.setAttribute('aria-pressed', String((b.dataset.filter === 'tout' ? null : b.dataset.filter) === ui.filter));
    for (const c of root.querySelectorAll('.sv-card')) c.hidden = ui.filter !== null && c.dataset.f !== ui.filter;
  }

  function render(root, state, ctx = {}) {
    if (globalThis.CapFiche) CapFiche.refresh(state); // the sheet opens from here too
    if (!CapUI.gate(root, state, EMPTY)) { delete root.dataset.outlook; return; }
    const snap = state.snapshot;
    const o = ctx.outlook;
    root.dataset.outlook = (o && o.mail && o.mail.status) || 'loading';
    if (Object.hasOwn(CapUI.intent, 'suiviFilter')) { // from Accueil's figures, read once: Refus has its filter, the others show every card
      ui.filter = CapUI.intent.suiviFilter === 'refus' ? 'refus' : null;
      delete CapUI.intent.suiviFilter;
    }
    const cards = model(snap, ctx);
    const mail = o && o.mail ? [o.mail.status, o.mail.reason, o.mail.stale, o.mail.canAuthorize, o.mail.authorizing] : null;
    const sig = JSON.stringify([CapUI.today(), mail, cards]);
    CapUI.rebuild(root, 'suivi', sig, () => paint(root, snap, cards, ctx));
    applyFilter(root);
  }

  async function copyFollowup(btn) {
    const box = btn.closest('.sv-follow');
    const text = shown.texts.get(Number(btn.dataset.copy));
    if (!box || text == null) return;
    const err = box.querySelector('.req-err');
    err.hidden = true;
    if (await CapUI.copyText(text, box.querySelector('.followup-text'))) CapUI.toast('Texte de relance copié.');
    else { err.textContent = CapUI.COPY_FAILED; err.hidden = false; }
  }

  // « J'ai relancé »: one relance request (the button is disabled at once: a second click does nothing).
  async function relance(btn) {
    const num = Number(btn.dataset.relance);
    if (!Number.isInteger(num) || btn.disabled || sending.has(num)) return;
    const box = btn.closest('.sv-follow');
    const err = box.querySelector('.req-err');
    btn.disabled = true;
    sending.add(num);
    err.hidden = true;
    try {
      await CapData.requestRelance(num);
      sending.delete(num);
      const act = box.isConnected ? box.querySelector('.sv-act') : null;
      if (act) { act.innerHTML = RELANCE_DONE; act.firstChild.focus(); }
    } catch (e) {
      sending.delete(num);
      if (btn.isConnected) btn.disabled = false;
      err.textContent = (e && e.message) || 'La demande n\'a pas pu être enregistrée.';
      err.hidden = false;
    }
  }

  // « Confirmer » / « Ignorer »: as on Accueil; the row leaves, and « Dernières nouvelles » once it has nothing left.
  async function settle(li, confirm) {
    if (!(await CapUI.proposals.settle(li, shown.proposals.get(li.dataset.proposal), confirm))) return;
    const news = li.closest('.sv-news');
    li.remove();
    if (news && !news.querySelector('.sv-mail, [data-proposal]')) news.remove();
  }

  // one delegated listener per root
  function bind(root) {
    if (root.__capSuivi) return;
    root.__capSuivi = true;
    root.addEventListener('click', (e) => {
      const auth = e.target.closest('[data-authorize]');
      if (auth) { if (!auth.disabled) CapOutlook.authorize(auth.dataset.authorize); return; } // callTool runs inside this click
      const f = e.target.closest('[data-filter]');
      if (f) { ui.filter = f.dataset.filter === 'tout' ? null : f.dataset.filter; applyFilter(root); return; }
      const copy = e.target.closest('[data-copy]');
      if (copy) { copyFollowup(copy); return; }
      const rel = e.target.closest('[data-relance]');
      if (rel) { relance(rel); return; }
      const act = e.target.closest('[data-confirm], [data-ignore]');
      if (act) { const li = act.closest('[data-proposal]'); if (li) settle(li, act.hasAttribute('data-confirm')); return; }
      // a tap anywhere on a card opens its sheet, except on its links, buttons, proposals and the text to copy
      const head = e.target.closest('[data-open]');
      if (!head && e.target.closest('a, button, .prop, .followup-box, .req-err')) return;
      const card = e.target.closest('.sv-card[data-num]');
      const n = card ? parseInt(card.dataset.num, 10) : NaN;
      if (Number.isInteger(n) && globalThis.CapFiche) CapFiche.open(n);
    });
  }

  Screens.suivi = { render(root, state, ctx) { bind(root); render(root, state, ctx); } };
})();
