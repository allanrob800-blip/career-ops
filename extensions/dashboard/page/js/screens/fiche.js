/*
 * The sheet (« fiche ») of one offer: only what helps decide and fill an application form. Top to bottom:
 *   top      Retour (the dialog only), « Voir l'annonce »;
 *   head     company tile, role, company, score;
 *   facts    location (« hybride » / « télétravail » when the posting says so), contract (only when the snapshot has
 *            one), salary or « Salaire non publié », the posting's age;
 *   actions  by state: no dossier « Préparer le dossier » (under 4/5, a question first), or for an offer seen only on an
 *            aggregator (unconfirmed) a note and « Préparer quand même » (always a question first, the only one); a ready dossier « Valider »
 *            and « Retoucher »; validated « J'ai postulé » and « Annuler la validation »; sent the status and its date,
 *            « Mettre à jour » (Entretien, Refus, Offre, Abandon), then « Relancer » when a follow-up is due; a request
 *            on its way: CapUI.requestLine (« Demandé », « Envoyée à Claude », « En cours », « Refusée : raison »). Every request goes through CapWake (« Ce sera fait à la routine de demain matin »
 *            when Claude cannot be woken);
 *   dossier  « Ton dossier »: CV and letter thumbnails, which open the page viewer (« Télécharger »);
 *   form     « Pour le formulaire »: rows to tap to copy. A value never confirmed is a field to fill, never guessed;
 *            what is typed is copied and kept (`kit` request, or `why` for « Pourquoi … ? »);
 *   know     « À savoir avant d'envoyer »: the report's first strength and first gap;
 *   contact  the recruiter, « Copier le message », « J'ai contacté ».
 * Two places for the same sheet: a dialog (open: from any tab, full screen on a phone) and, from 900px, the pane next
 * to the Offres list (mount, show). Each section is rebuilt only when its markup changes (refresh), keeping a field
 * being typed and the focus. Every value from the snapshot is untrusted: text through esc(), links through safeHref().
 */
(() => {
  'use strict';
  const { contactOf, dossierOf, validationOf, expectedOf, cvPages, isObj, txt, parisDay } = CapUI.rowParts;
  const { esc } = CapUI;
  const BUSY = CapUI.REQ.BUSY;
  const FAILED = 'La demande n\'a pas pu être enregistrée.';
  const KIT_ROWS = [['notice', 'Disponibilité'], ['salary_sentence', 'Prétentions'], ['mobility', 'Mobilité']];
  const RELANCE_STATUSES = new Set(['Applied', 'Responded', 'Assessment', 'Interview']);
  // « Mettre à jour » a sent application: the statuses offered, on a row that is not closed yet
  const UPDATES = [['Interview', 'Entretien'], ['Rejected', 'Refus'], ['Offer', 'Offre'], ['Discarded', 'Abandon']];
  const UPDATABLE = new Set(['Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer']);
  const one = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtScore = (s) => one.format(s);
  const score = (a) => (typeof a.score === 'number' && Number.isFinite(a.score) ? a.score : null);
  const ms = (v) => { const t = Date.parse(typeof v === 'string' ? v : ''); return Number.isNaN(t) ? null : t; };

  let current = null; // the last state handed to refresh()
  let ctx = {}; // the screens' context handed to refresh() (ctx.wake: CapWake.status())
  const woke = new Map(); // request id -> what CapWake answered (true / false); absent while Claude is being woken
  const local = new Map(); // 'kit:<key>' | 'why:<num>' -> {id, value}: written here, before the listener has it
  const busy = new Set(); // '<num>:<action>' while its request is being written and Claude woken
  let detail = null; // the dialog's sheet
  let pane = null; // { el, sheet | null }

  const appOf = (state, num) => (state && state.snapshot && Array.isArray(state.snapshot.apps) ? state.snapshot.apps.find((x) => isObj(x) && x.num === num) : null);

  // ---- requests: the latest one of a row among `types`, the page's own included (not delivered yet) ----
  function latestReq(num, state, types, ok = () => true) {
    let best = null;
    const take = (r) => { if (!best || String(r.created_at) > String(best.created_at) || (r.created_at === best.created_at && r.id > best.id)) best = r; };
    for (const r of state.pending) if (r.ref === num && types.includes(r.type) && ok(r)) take(r);
    for (const t of types) {
      const o = globalThis.CapData && CapData.pendingOf ? CapData.pendingOf(num, t) : null;
      if (o && !state.pending.some((r) => r.id === o.id)) {
        const r = { id: o.id, type: t, created_at: o.at, state: 'pending', to_status: t === 'status' ? expectedOf({ num }) : null };
        if (ok(r)) take(r);
      }
    }
    return best;
  }
  // applied after the snapshot was made: its result is not on the page yet
  const appliedAfter = (r, snap) => r.state === 'applied' && (ms(r.applied_at) ?? 0) > (ms(snap.generated_at) ?? 0);
  // CapUI.requestLine: « Demandé » / « Envoyée à Claude » / « Ce sera fait à la routine de demain matin » / « En cours » /
  // « Refusée : raison »; no request (a dossier being prepared by the routine): « En cours ».
  const lineText = (r) => (r ? CapUI.requestLine(r, woke.get(r.id), ctx.wake) : BUSY);
  const lineHtml = (r, text) => `<p class="fiche-req${r && r.state === 'rejected' ? ' is-refused' : ''}" role="status" tabindex="-1">${esc(text || lineText(r))}</p>`;

  // ---- top, head, facts ----
  const CHEV = '<svg class="fiche-chev" viewBox="0 0 10 16" aria-hidden="true"><path d="M8 2 2 8l6 6"/></svg>';
  function topHtml(sh, a) {
    const href = CapUI.safeHref(a.url);
    const back = sh.kind === 'dialog' ? `<button type="button" class="fiche-back" data-dlg-close>${CHEV}<span>Retour</span></button>` : '<span></span>';
    return `${back}${href ? `<a class="fiche-ann" href="${esc(href)}" target="_blank" rel="noopener noreferrer">Voir l'annonce</a>` : ''}`;
  }
  function headHtml(sh, a) {
    const co = CapUI.companyLabel(a);
    const l = CapUI.logo(co);
    const s = score(a);
    return `<span class="logo fiche-logo" style="--logo:${l.bg}" aria-hidden="true">${esc(l.initials)}</span>
      <div class="fiche-titles"><h2 class="fiche-role" id="${sh.idp}-title">${esc(txt(a.role) || co)}</h2><p class="fiche-co">${esc(co)}</p></div>
      ${s == null ? '' : CapUI.pillHtml(fmtScore(s), s >= 4 ? 'good' : 'neutral')}`;
  }
  // The place of the posting and how it is worked: a segment of the location that names the mode is dropped from the
  // place (« Lyon (hybride) » → « Lyon, hybride »; « Télétravail complet » → « télétravail »).
  const REMOTE = /t[ée]l[ée]\s?-?travail|remote|[àa] distance/i;
  const HYBRID = /hybrid/i;
  function placeOf(a) {
    const loc = txt(a.location);
    const mode = HYBRID.test(loc) ? 'hybride' : REMOTE.test(loc) ? 'télétravail' : '';
    const place = loc.split(/[,()/|·–—]| - /).map((x) => x.trim()).filter((x) => x && !HYBRID.test(x) && !REMOTE.test(x)).join(', ') || txt(a.commune);
    return [place, mode].filter(Boolean).join(', ');
  }
  function factsHtml(sh, a) {
    const fact = (t, cls = '') => `<li class="fact${cls}">${esc(t)}</li>`;
    const salary = txt(a.salary);
    const age = CapUI.ageBadge(a);
    return [
      placeOf(a) ? fact(placeOf(a)) : '',
      txt(a.contract) ? fact(txt(a.contract)) : '',
      salary ? fact(salary) : fact('Salaire non publié', ' fact-warn'),
      age ? `<li class="fact fact-age${/badge-late/.test(age) ? ' fact-late' : ''}">${age}</li>` : '',
    ].join('');
  }

  // ---- actions ----
  const btn = (act, label, cls = 'btn-acc') => `<button type="button" class="btn ${cls}" data-act="${act}">${esc(label)}</button>`;
  const row = (...b) => `<div class="fiche-btns">${b.join('')}</div>`;
  function statusPill(s) {
    const t = CapUI.tone(s);
    return CapUI.pillHtml(CapUI.statusLabel(s), t === 'good' || t === 'acc' ? t : 'neutral');
  }
  // « Mettre à jour » (a disclosure) and its four statuses, or the status asked and its state line while on its way.
  function majHtml(sh, a, snap, state) {
    if (!UPDATABLE.has(a.status)) return '';
    const st = latestReq(a.num, state, ['status']);
    if (st && st.to_status && st.to_status !== a.status && (st.state === 'pending' || appliedAfter(st, snap))) {
      return `<p class="fiche-status">${statusPill(st.to_status)}</p>${lineHtml(st)}`;
    }
    const open = sh.ui.maj;
    const list = UPDATES.filter(([s]) => s !== a.status)
      .map(([s, label]) => `<button type="button" class="btn btn-soft" data-act="set-status" data-status="${s}">${esc(label)}</button>`).join('');
    return `<div class="fiche-maj"><button type="button" class="fiche-link fiche-maj-open" data-act="maj" aria-expanded="${open}" aria-controls="${sh.idp}-maj">Mettre à jour</button>
      <div class="fiche-maj-list" id="${sh.idp}-maj" role="group" aria-label="Nouveau statut"${open ? '' : ' hidden'}>${list}</div>
      ${st && st.state === 'rejected' ? lineHtml(st) : ''}</div>`;
  }
  function sentHtml(sh, a, snap, state) {
    const day = CapUI.SENT.has(a.status) || a.status === 'Speculative' ? a.applied_on : a.last_change;
    const head = `<p class="fiche-status">${statusPill(a.status)}${CapUI.isoDay(day) ? `<span class="fiche-date">le ${esc(CapUI.fmtDay(day))}</span>` : ''}</p>`
      + majHtml(sh, a, snap, state);
    const f = (Array.isArray(snap.followups_due) ? snap.followups_due : []).find((x) => isObj(x) && x.num === a.num);
    if (!f || !RELANCE_STATUSES.has(a.status)) return head;
    const rl = latestReq(a.num, state, ['relance']);
    if (rl && (rl.state === 'pending' || appliedAfter(rl, snap))) return head + lineHtml(rl);
    const refused = rl && rl.state === 'rejected' ? lineHtml(rl) : '';
    if (!sh.ui.relance) return head + row(btn('relance', 'Relancer')) + refused;
    const text = CapUI.plainText(typeof f.text === 'string' ? f.text : '');
    return `${head}<div class="fiche-relance">${text ? `<p class="fiche-text relance-text">${esc(text)}</p>` : ''}
      ${row(text ? btn('relance-copy', 'Copier', 'btn-soft') : '', btn('relanced', 'J\'ai relancé'))}</div>${refused}`;
  }
  function confirmHtml(s) {
    return `<div class="fiche-confirm"><p>${esc(`Note ${fmtScore(s)}/5, sous ton seuil de 4 : préparer quand même ?`)}</p>
      ${row(btn('prepare-yes', 'Préparer'), btn('prepare-no', 'Annuler', 'btn-soft'))}</div>`;
  }
  // « Préparer quand même »: an offer seen only on an aggregator (snapshot unconfirmed). Its question stands for the
  // score one too: an offer under 4/5 and unconfirmed is asked once.
  const UNCONFIRMED_NOTE = 'Annonce vue seulement sur un site d\'annonces, pas sur le site de l\'employeur : elle est peut-être déjà pourvue.';
  const UNCONFIRMED_ASK = 'Préparer le dossier même si l\'annonce n\'est pas confirmée chez l\'employeur ?';
  function confirmUnconfirmedHtml() {
    return `<div class="fiche-confirm"><p>${esc(UNCONFIRMED_ASK)}</p>
      ${row(btn('prepare-force-yes', 'Préparer quand même'), btn('prepare-no', 'Annuler', 'btn-soft'))}</div>`;
  }
  const unconfirmedHtml = () => `<p class="fiche-note">${esc(UNCONFIRMED_NOTE)}</p>${row(btn('prepare-force', 'Préparer quand même'))}`;
  function retoucheHtml(sh) {
    return `<form class="fiche-form" data-key="retouche" novalidate>
      <label class="fiche-label" for="${sh.idp}-retouche">Ce qu'il faut retoucher</label>
      <textarea id="${sh.idp}-retouche" rows="3" maxlength="500" placeholder="Ex. : mettre le projet le plus récent en avant"></textarea>
      <p class="req-err" role="alert" hidden></p>
      ${row('<button type="submit" class="btn btn-acc">Envoyer</button>', btn('retouche-cancel', 'Annuler', 'btn-soft'))}</form>`;
  }
  function actionsHtml(sh, a, snap, state) {
    const num = a.num;
    if (a.status !== 'Evaluated') return sentHtml(sh, a, snap, state);
    // a status change on its way (« J'ai postulé », or one asked elsewhere)
    const st = latestReq(num, state, ['status']);
    if (st && st.to_status && st.to_status !== 'Evaluated' && (st.state === 'pending' || appliedAfter(st, snap))) {
      return `<p class="fiche-status">${statusPill(st.to_status)}</p>${lineHtml(st)}`;
    }
    const stRefused = st && st.state === 'rejected' ? lineHtml(st) : '';
    const d = dossierOf(a);
    if (!d) {
      const pr = latestReq(num, state, ['preparer']);
      if (pr && pr.state !== 'rejected') return lineHtml(pr);
      if (a.prep_requested_at) return lineHtml(null, BUSY);
      const refused = pr ? lineHtml(pr) : '';
      if (a.unconfirmed === true) return (sh.ui.confirm ? confirmUnconfirmedHtml() : unconfirmedHtml()) + refused;
      if (sh.ui.confirm && score(a) != null) return confirmHtml(score(a));
      return row(btn('prepare', 'Préparer le dossier')) + refused;
    }
    const rt = latestReq(num, state, ['retouche']);
    if (rt && (rt.state === 'pending' || (rt.state === 'applied' && !(String(d.prepared_at || '') > String(rt.applied_at || ''))))) return lineHtml(rt);
    if (d.state === 'a_refaire' || d.retouche_pending) return lineHtml(null, BUSY);
    const val = latestReq(num, state, ['valider', 'devalider']);
    let on = d.state === 'pret' && validationOf(num, d).on;
    if (d.state === 'pret' && val && !CapData.pendingValidation(num) && appliedAfter(val, snap)) on = val.type === 'valider';
    const valLine = val && (val.state === 'pending' || val.state === 'rejected') ? lineHtml(val) : '';
    const rtLine = rt && rt.state === 'rejected' ? lineHtml(rt) : '';
    if (on) {
      return row(btn('applied', 'J\'ai postulé'), '<button type="button" class="fiche-link" data-act="unvalidate">Annuler la validation</button>') + (stRefused || valLine);
    }
    if (sh.ui.retouche) return retoucheHtml(sh) + rtLine;
    const buttons = d.state === 'pret' ? [btn('validate', 'Valider'), btn('retouche', 'Retoucher', 'btn-soft')] : [btn('retouche', 'Retoucher', 'btn-soft')];
    return row(...buttons) + (valLine || rtLine);
  }

  // ---- Ton dossier: the first page of the CV and of the letter, which open the viewer ----
  const VIEWS = {
    cv: { label: 'CV', pages: (a) => cvPages(a), url: (a) => a.cv_url, prefix: 'CV', stale: (a) => a.cv_stale === true },
    letter: { label: 'Lettre', pages: (a) => (dossierOf(a) ? dossierOf(a).letter_pages : []), url: (a) => (dossierOf(a) ? dossierOf(a).letter_url : null), prefix: 'Lettre', stale: (a) => !!(dossierOf(a) && dossierOf(a).letter_stale) },
  };
  function dossierHtml(sh, a) {
    const thumbs = Object.entries(VIEWS).map(([kind, v]) => {
      const first = v.pages(a)[0];
      return first ? `<button type="button" class="thumb" data-view="${kind}" aria-label="${esc(`Voir le ${kind === 'cv' ? 'CV' : 'la lettre'}`)}"><span class="thumb-page"><img src="${esc(first)}" alt="" width="1240" height="1754" decoding="async"></span><span class="thumb-label">${esc(v.label)}</span></button>` : '';
    }).join('');
    return thumbs ? `<h2 class="group-title">Ton dossier</h2><div class="thumbs">${thumbs}</div>` : '';
  }

  // ---- Pour le formulaire ----
  // A long answer reads « 3 phrases »; a short one is shown as it is (cut with an ellipsis).
  function shortValue(t) {
    const n = t.split(/[.!?…]+(?:\s+|$)/).filter((x) => x.trim()).length;
    return n >= 2 ? `${n} phrases` : t;
  }
  const kitValue = (snap, key) => {
    const k = (Array.isArray(snap.kit) ? snap.kit : []).find((x) => isObj(x) && x.key === key);
    return k && k.value != null ? String(k.value).trim() : '';
  };
  // The latest kit request of `key`, the page's own included.
  function latestKit(state, key) {
    let best = null;
    for (const r of state.pending) if (r.type === 'kit' && r.key === key && (!best || String(r.created_at) > String(best.created_at))) best = r;
    const own = local.get(`kit:${key}`);
    if (own && !state.pending.some((r) => r.id === own.id)) best = { id: own.id, type: 'kit', key, value: own.value, state: 'pending', created_at: '' };
    return best;
  }
  // The latest why request of a row, with the text typed here when the listener has not delivered it yet (a copy:
  // the state's own entries are never changed).
  function latestWhy(num, state) {
    const r = latestReq(num, state, ['why']);
    const own = local.get(`why:${num}`);
    return r && own && r.id === own.id && !r.text ? { ...r, text: own.value } : r;
  }
  function formHtml(sh, a, snap, state) {
    const d = dossierOf(a);
    const co = CapUI.companyLabel(a);
    sh.copy = new Map();
    let n = 0;
    const copyRow = (label, value, attrs = '') => {
      const id = `c${n++}`;
      sh.copy.set(id, value);
      return `<li><button type="button" class="row form-row" data-copy="${id}"${attrs}><span class="form-label">${esc(label)}</span><span class="form-value">${esc(shortValue(value))}</span></button></li>`;
    };
    const fillRow = (key, label) => `<li><button type="button" class="row form-row" data-fill="${key}"><span class="form-label">${esc(label)}</span><span class="form-value is-empty">À remplir</span></button></li>`;
    const fillForm = (key, label, area) => `<li class="form-li"><form class="fiche-form" data-key="${key}" novalidate>
        <label class="fiche-label" for="${sh.idp}-f-${key}">${esc(label)}</label>
        ${area ? `<textarea id="${sh.idp}-f-${key}" rows="3" maxlength="500"></textarea>` : `<input id="${sh.idp}-f-${key}" type="text" maxlength="300" autocomplete="off">`}
        <p class="req-err" role="alert" hidden></p>
        ${row(`<button type="submit" class="btn btn-acc">${area ? 'Envoyer' : 'Copier et garder'}</button>`, btn('fill-cancel', 'Annuler', 'btn-soft').replace('data-act', `data-key="${key}" data-act`))}</form></li>`;
    const note = (r) => `<li class="form-note">${lineHtml(r)}</li>`;
    const rows = [];
    for (const [key, label] of KIT_ROWS) {
      const kr = latestKit(state, key);
      const fresh = kr && (kr.state === 'pending' || appliedAfter(kr, snap)) ? txt(kr.value) : '';
      const value = fresh || kitValue(snap, key);
      if (value) rows.push(copyRow(label, value));
      else rows.push(sh.ui.fill.has(key) ? fillForm(key, label, false) : fillRow(key, label));
      if (kr && (kr.state === 'pending' || (kr.state === 'rejected' && !value))) rows.push(note(kr));
    }
    if (d && d.source_choice) rows.push(copyRow('Source', CapUI.plainText(d.source_choice)));
    const annonce = d ? d.answers.filter((x) => x.origin === 'annonce') : [];
    if (d) {
      const label = `Pourquoi ${co} ?`;
      const answer = d.answers.find((x) => /pourquoi/i.test(x.q) && x.origin !== 'annonce');
      const wr = latestWhy(a.num, state);
      // pending, or applied after the snapshot was made: the text sent stays until the snapshot carries it
      const sent = wr && (wr.state === 'pending' || appliedAfter(wr, snap)) ? txt(wr.text) : '';
      const text = sent || (answer ? answer.a : '') || d.why_draft || '';
      if (text) rows.push(copyRow(label, CapUI.plainText(text)));
      else if (d.has_why && !sh.ui.fill.has('why')) rows.push(`<li><span class="row form-row row-static"><span class="form-label">${esc(label)}</span><span class="form-value">Déjà donnée</span></span></li>`);
      else if (!sh.ui.fill.has('why')) rows.push(fillRow('why', label));
      if (sh.ui.fill.has('why')) rows.push(fillForm('why', label, true));
      else if (text || d.has_why) rows.push('<li class="form-note"><button type="button" class="fiche-link" data-act="why-open">Réécrire avec mes mots</button></li>');
      if (wr && (wr.state === 'pending' || wr.state === 'rejected')) rows.push(note(wr));
    }
    for (const x of annonce) rows.push(copyRow(x.q, CapUI.plainText(x.a)));
    return `<h2 class="group-title">Pour le formulaire</h2><ul class="group-list form-list">${rows.join('')}</ul>`;
  }

  // ---- À savoir avant d'envoyer ----
  function knowHtml(sh, a, snap) {
    const r = a.report_num != null ? (Array.isArray(snap.reports) ? snap.reports : []).find((x) => isObj(x) && x.num === a.report_num) : null;
    if (!r) return '';
    const first = (arr) => (Array.isArray(arr) ? arr.map(CapUI.cleanBullet).find(Boolean) : '') || '';
    const good = first(r.strengths), gap = first(r.gaps);
    if (!good && !gap) return '';
    return `<h2 class="group-title">À savoir avant d'envoyer</h2><div class="group-list fiche-know">
      ${good ? `<p><b class="know-good">Pour toi</b> : ${esc(good)}</p>` : ''}${gap ? `<p><b class="know-gap">À vérifier</b> : ${esc(gap)}</p>` : ''}</div>`;
  }

  // ---- Contact ----
  const PERSON = '<span class="contact-ico" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg></span>';
  const dayOf = (iso) => { const t = ms(iso); return t == null ? null : CapUI.fmtDay(parisDay.format(new Date(t))); };
  function contactHtml(sh, a, snap, state) {
    const c = contactOf(a);
    if (!c) return '';
    const title = c.name || c.title || 'Recruteur';
    const sub = c.name && c.title ? c.title : '';
    const inner = `${PERSON}<span class="row-text"><span class="row-title">${esc(title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span>`;
    const href = c.profile_href || c.search_href;
    const person = href
      ? `<a class="row" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}<svg class="row-chev" viewBox="0 0 8 14" aria-hidden="true"><path d="M1 1l6 6-6 6"/></svg></a>`
      : `<div class="row row-static">${inner}</div>`;
    const msg = CapUI.plainText(c.message || c.note);
    sh.message = msg;
    const cr = latestReq(a.num, state, ['contacte']);
    let state2;
    if (c.contacted_at) state2 = `<p class="fiche-req" role="status" tabindex="-1">${esc(`Contacté le ${dayOf(c.contacted_at) || '—'}`)}</p>`;
    else if (cr && (cr.state === 'pending' || appliedAfter(cr, snap))) state2 = lineHtml(cr);
    else state2 = row(msg ? btn('copy-msg', 'Copier le message', 'btn-soft') : '', btn('contacted', 'J\'ai contacté')) + (cr && cr.state === 'rejected' ? lineHtml(cr) : '');
    if (c.contacted_at && msg) state2 = row(btn('copy-msg', 'Copier le message', 'btn-soft')) + state2;
    return `<h2 class="group-title">Contact</h2><div class="group-list"><div class="contact-person">${person}</div><div class="contact-acts">${state2}</div></div>`;
  }

  // ---- the sheet: sections, painted when their markup changes ----
  const SECTIONS = [
    ['top', 'div', 'fiche-top', topHtml], ['head', 'header', 'fiche-head', headHtml], ['facts', 'ul', 'fiche-facts', factsHtml],
    ['actions', 'div', 'fiche-acts', actionsHtml], ['dossier', 'section', 'fiche-sec', dossierHtml], ['form', 'section', 'fiche-sec', formHtml],
    ['know', 'section', 'fiche-sec', knowHtml], ['contact', 'section', 'fiche-sec', contactHtml],
  ];
  const sheetHtml = (num) => `<div class="fiche" data-num="${esc(num)}"><div class="fiche-main">${SECTIONS.map(([k, tag, cls]) => `<${tag} class="${cls}" data-sec="${k}"></${tag}>`).join('')}</div></div>`;

  // A selector that finds the twin of `el` after its section is rebuilt.
  function twinOf(el) {
    if (el.id) return `#${CSS.escape(el.id)}`;
    if (el.dataset && el.dataset.status) return `[data-status="${CSS.escape(el.dataset.status)}"]`;
    for (const k of ['act', 'fill', 'copy', 'view']) if (el.dataset && el.dataset[k]) return `[data-${k}="${CSS.escape(el.dataset[k])}"]`;
    if (el.matches && el.matches('form [type=submit]')) return `form[data-key="${CSS.escape(el.closest('form').dataset.key)}"] [type=submit]`;
    return null;
  }
  // Rebuilds a section when its markup changed; the fields keep what was typed, the focus stays (or goes to the
  // state line, or the first control, when its element is gone).
  function patch(el, html) {
    if (el.__html === html) return;
    const act = document.activeElement;
    const had = act && el.contains(act);
    const twin = had ? twinOf(act) : null;
    const sel = had && act.selectionStart != null ? [act.selectionStart, act.selectionEnd] : null;
    const vals = [...el.querySelectorAll('input[id], textarea[id]')].map((f) => [f.id, f.value]);
    el.innerHTML = html;
    el.__html = html;
    el.hidden = !html;
    for (const [id, v] of vals) { const f = el.querySelector(`#${CSS.escape(id)}`); if (f) f.value = v; }
    if (!had) return;
    const n = (twin && el.querySelector(twin)) || el.querySelector('.fiche-req') || el.querySelector('button, a[href], input, textarea');
    if (!n) return;
    n.focus();
    if (sel && n.setSelectionRange) try { n.setSelectionRange(...sel); } catch { /* not a text field */ }
  }

  function paint(sh) {
    const a = appOf(current, sh.num);
    if (!a || !sh.root.isConnected) return;
    sh.a = a;
    const snap = current.snapshot;
    for (const [k, , , fn] of SECTIONS) patch(sh.root.querySelector(`[data-sec=${k}]`), fn(sh, a, snap, current));
  }
  const live = () => [detail, pane && pane.sheet].filter((s) => s && s.root.isConnected);
  const repaint = () => live().forEach(paint);

  // ---- gestures ----
  // One request: written, then Claude woken on it (CapWake, from the tap itself). The section shows « Demandé », then
  // « Envoyée à Claude » or « Ce sera fait à la routine de demain matin ». A second tap while it runs does nothing.
  async function run(sh, key, make, anchor, onId) {
    const k = `${sh.num}:${key}`;
    if (busy.has(k)) return false;
    busy.add(k);
    if (anchor) anchor.disabled = true;
    let req;
    try { req = make(); } catch (e) { req = Promise.reject(e); }
    const wake = globalThis.CapWake ? CapWake.after(req, anchor) : null;
    let id;
    try { ({ id } = await req); } catch (e) {
      busy.delete(k);
      if (anchor && anchor.isConnected) anchor.disabled = false;
      CapUI.toast((e && e.message) || FAILED, 'error');
      return false;
    }
    if (onId) onId(id);
    repaint();
    const w = wake ? await wake : null;
    woke.set(id, !!(w && w.woke));
    busy.delete(k);
    repaint();
    return true;
  }

  // Shows `text` under `after`, selected, when the clipboard refused it.
  function selectable(after, text) {
    const host = after.closest('li') || after.parentElement;
    let p = host.querySelector(':scope > .form-full');
    if (!p) { p = document.createElement('p'); p.className = 'form-full'; host.append(p); }
    p.textContent = text;
    const sel = getSelection(), range = document.createRange();
    range.selectNodeContents(p);
    sel.removeAllRanges(); sel.addRange(range);
  }
  async function copy(text, near, shown) {
    if (await CapUI.copyText(text, shown || null)) { CapUI.toast('Copié'); return true; }
    if (!shown && near) selectable(near, text);
    CapUI.toast(CapUI.COPY_FAILED, 'error');
    return false;
  }
  const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  function focusIn(sh, sel) { const n = sh.root.querySelector(sel); if (n) n.focus(); }

  function onClick(sh, e) {
    const t = e.target;
    const th = t.closest('.thumb[data-view]');
    if (th) { sh.showView(th.dataset.view); return; }
    if (t.closest('.cv-back')) { sh.hideView(); return; }
    const cp = t.closest('[data-copy]');
    if (cp) { const v = sh.copy && sh.copy.get(cp.dataset.copy); if (v != null) copy(v, cp); return; }
    const fill = t.closest('[data-fill]');
    if (fill) { sh.ui.fill.add(fill.dataset.fill); paint(sh); focusIn(sh, `#${sh.idp}-f-${fill.dataset.fill}`); return; }
    const b = t.closest('[data-act]');
    if (!b || b.disabled) return;
    const a = sh.a, num = sh.num;
    const d = a ? dossierOf(a) : null;
    switch (b.dataset.act) {
      case 'prepare':
        if (score(a) != null && score(a) < 4) { sh.ui.confirm = true; paint(sh); focusIn(sh, '[data-act=prepare-yes]'); return; }
        run(sh, 'preparer', () => CapData.requestPrepare(num), b);
        return;
      case 'prepare-yes':
        run(sh, 'preparer', () => CapData.requestPrepare(num), b).then(() => { sh.ui.confirm = false; paint(sh); });
        return;
      case 'prepare-force': sh.ui.confirm = true; paint(sh); focusIn(sh, '[data-act=prepare-force-yes]'); return;
      case 'prepare-force-yes':
        run(sh, 'preparer', () => CapData.requestPrepare(num, { force: true }), b).then(() => { sh.ui.confirm = false; paint(sh); });
        return;
      case 'prepare-no': sh.ui.confirm = false; paint(sh); focusIn(sh, '[data-act=prepare], [data-act=prepare-force]'); return;
      case 'validate': if (d) run(sh, 'valider', () => CapData.requestValidate(num, d.prepared_at), b); return;
      case 'unvalidate': run(sh, 'valider', () => CapData.requestUnvalidate(num), b); return;
      case 'retouche': sh.ui.retouche = true; paint(sh); focusIn(sh, `#${sh.idp}-retouche`); return;
      case 'retouche-cancel': sh.ui.retouche = false; paint(sh); focusIn(sh, '[data-act=retouche]'); return;
      case 'applied': run(sh, 'status', () => CapData.requestStatus(num, 'Applied'), b); return;
      case 'maj': sh.ui.maj = !sh.ui.maj; paint(sh); focusIn(sh, '[data-act=maj]'); return;
      case 'set-status': {
        const to = b.dataset.status;
        if (!UPDATES.some(([s]) => s === to)) return;
        run(sh, 'status', () => CapData.requestStatus(num, to), b).then((ok) => { if (ok) { sh.ui.maj = false; paint(sh); } });
        return;
      }
      case 'relance': sh.ui.relance = true; paint(sh); focusIn(sh, '[data-act=relance-copy], [data-act=relanced]'); return;
      case 'relance-copy': { const p = sh.root.querySelector('.relance-text'); if (p) copy(p.textContent, b, p); return; }
      case 'relanced': run(sh, 'relance', () => CapData.requestRelance(num), b).then((ok) => { if (ok) { sh.ui.relance = false; paint(sh); } }); return;
      case 'copy-msg': if (sh.message) copy(sh.message, b); return;
      case 'contacted': run(sh, 'contacte', () => CapData.requestContacted(num), b); return;
      case 'why-open': sh.ui.fill.add('why'); paint(sh); focusIn(sh, `#${sh.idp}-f-why`); return;
      case 'fill-cancel': {
        const key = b.dataset.key;
        sh.ui.fill.delete(key); paint(sh);
        focusIn(sh, key === 'why' ? '[data-act=why-open], [data-fill=why]' : `[data-fill="${key}"]`);
        return;
      }
      case 'download': sh.download(b); return;
      default:
    }
  }

  function onSubmit(sh, e) {
    const form = e.target.closest('form.fiche-form');
    if (!form) return;
    e.preventDefault();
    const key = form.dataset.key;
    const field = form.querySelector('input, textarea');
    const send = form.querySelector('[type=submit]');
    const err = form.querySelector('.req-err');
    const value = oneLine(field.value);
    const fail = (m) => { err.textContent = m; err.hidden = !m; };
    if (!value) { fail('Écris d\'abord ta réponse.'); field.focus(); return; }
    fail('');
    const num = sh.num;
    if (key === 'retouche') {
      run(sh, 'retouche', () => CapData.requestRetouche(num, value), send).then((ok) => { if (ok) { sh.ui.retouche = false; paint(sh); } });
    } else if (key === 'why') {
      run(sh, 'why', () => CapData.requestWhy(num, value), send, (id) => local.set(`why:${num}`, { id, value }))
        .then((ok) => { if (ok) { sh.ui.fill.delete('why'); paint(sh); } });
    } else if (KIT_ROWS.some(([k]) => k === key)) {
      copy(value, null, field); // what is typed is copied now (the tap allows it), and kept
      run(sh, `kit:${key}`, () => CapData.requestKit(key, value), send, (id) => local.set(`kit:${key}`, { id, value }))
        .then((ok) => { if (ok) { sh.ui.fill.delete(key); paint(sh); } });
    }
  }

  // ---- the page viewer: one image per page, as wide as the sheet; « Télécharger » where the host saves files ----
  // `extra`: more buttons for the bar (Documents adds « Ouvrir l'offre »); `hidden`: false when the view is the whole dialog.
  function viewHtml(kind, a, pages, extra = '', hidden = true) {
    const v = VIEWS[kind];
    const n = pages.length;
    return `<div class="cv-view" data-view="${kind}"${hidden ? ' hidden' : ''}>
      <div class="cv-bar"><button type="button" class="btn btn-soft cv-back">${CHEV}<span>Retour</span></button>
        <span class="cv-bar-acts">${CapUI.blobHref(v.url(a)) ? `<button type="button" class="btn btn-soft" data-act="download" data-dl="${kind}" hidden>${CapUI.ICON.download}<span>Télécharger</span></button>` : ''}${extra}</span></div>
      ${v.stale(a) ? `<p class="cv-stale small">${kind === 'cv' ? 'Ce CV a été modifié depuis.' : 'Cette lettre a été modifiée depuis.'}</p>` : ''}
      <div class="cv-pages">${pages.map((src, i) => `<figure class="cv-page"><img src="${esc(src)}" alt="${v.label} — page ${i + 1} sur ${n}" width="1240" height="1754" loading="lazy" decoding="async"></figure>`).join('')}</div></div>`;
  }
  const CV_MISSING = 'Page indisponible.';
  // A viewer's own wiring: a page that fails to load keeps its place as a message (error does not bubble: capture
  // phase), « Télécharger » appears only where the host can save files.
  function wireView(view) {
    view.addEventListener('error', (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !img.closest('.cv-page')) return;
      const msg = document.createElement('p');
      msg.className = 'cv-missing';
      msg.textContent = CV_MISSING;
      img.replaceWith(msg);
    }, true);
    const dl = view.querySelector('[data-act=download]');
    if (dl) CapUI.downloads().then((ns) => { if (!ns) dl.remove(); else dl.hidden = false; });
    return view;
  }
  // Saves the PDF of `kind` for application `a`; removes the button where the host cannot save files.
  async function downloadView(kind, a, b) {
    const v = VIEWS[kind];
    if (!a || !v) return;
    const res = await CapUI.downloadAsset(v.url(a), CapUI.pdfName(v.prefix, String(a.company ?? '')));
    if (res === 'unavailable') b.remove();
  }

  // Builds the live sheet object inside `container` ({el: the dialog or the pane block, scroller}).
  function makeSheet(kind, num, el, scroller) {
    const sh = { kind, num, el, scroller, idp: kind === 'dialog' ? 'app-detail' : 'app-pane', root: el.querySelector('.fiche'), a: null, copy: null, message: '',
      ui: { confirm: false, retouche: false, relance: false, maj: false, fill: new Set() }, views: {}, shown: null, scrollBack: 0 };
    const main = sh.root.querySelector('.fiche-main');
    sh.showView = (k) => {
      const a = sh.a;
      const pages = a ? VIEWS[k].pages(a) : [];
      if (!pages.length) return;
      let view = sh.views[k];
      if (!view) {
        sh.root.insertAdjacentHTML('beforeend', viewHtml(k, a, pages));
        view = sh.views[k] = wireView(sh.root.querySelector(`.cv-view[data-view="${k}"]`));
      }
      sh.scrollBack = sh.scroller.scrollTop;
      main.hidden = true;
      view.hidden = false;
      sh.shown = k;
      sh.el.classList.add('is-cv');
      sh.scroller.scrollTop = 0;
      view.querySelector('.cv-back').focus();
    };
    sh.hideView = () => {
      const view = sh.shown && sh.views[sh.shown];
      if (!view || view.hidden) return false;
      view.hidden = true;
      main.hidden = false;
      sh.el.classList.remove('is-cv');
      sh.scroller.scrollTop = sh.scrollBack;
      const opener = main.querySelector(`.thumb[data-view="${sh.shown}"]`);
      sh.shown = null;
      if (opener) opener.focus();
      return true;
    };
    sh.download = (b) => downloadView(b.dataset.dl, sh.a, b);
    // a thumbnail that cannot load stays a blank page (error does not bubble: capture phase)
    sh.root.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement && e.target.closest('.thumb')) e.target.remove(); }, true);
    sh.root.addEventListener('click', (e) => onClick(sh, e));
    sh.root.addEventListener('submit', (e) => onSubmit(sh, e));
    return sh;
  }

  // ---- the dialog (phone, or opened from another tab): full screen below 720px ----
  function openDetail(num) {
    const a = appOf(current, num);
    if (!a) return;
    if (pane && pane.sheet) paneEmpty(); // one sheet at a time
    let sh = null;
    const dlg = CapUI.dialog({ id: 'app-detail', title: '', html: sheetHtml(num), onClose: () => { if (detail === sh) detail = null; }, onEscape: () => (sh ? sh.hideView() : false) });
    dlg.el.querySelector('.dlg-head').remove(); // the sheet's own top bar replaces the title and ×; its role names the dialog
    dlg.el.classList.add('dlg-fiche');
    sh = makeSheet('dialog', num, dlg.el, dlg.el.querySelector('.dlg-panel'));
    detail = sh;
    paint(sh);
    const back = sh.root.querySelector('.fiche-back');
    if (back) back.focus();
  }

  // ---- the pane of the split view (Offres from 900px): the same sheet, in a column next to the list ----
  const PANE_EMPTY = 'Choisis une offre dans la liste.';
  function paneEmpty() {
    if (!pane) return;
    pane.sheet = null;
    pane.el.innerHTML = `<div class="pane-empty"><p>${esc(pane.empty)}</p></div>`;
  }
  // mount(el, empty?): the pane of a split view; `empty` is what it says while no sheet is shown. Idempotent for the same element.
  function mount(el, empty) {
    if (!(el instanceof Element)) return;
    if (pane && pane.el === el) return;
    if (pane) pane.el.innerHTML = ''; // the pane left behind keeps no sheet (its ids would double those of the new one)
    pane = { el, sheet: null, empty: typeof empty === 'string' && empty ? empty : PANE_EMPTY };
    paneEmpty();
    // Escape inside the pane leaves the page viewer (the dialog has its own handler)
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !pane || pane.el !== el || !pane.sheet) return;
      if (pane.sheet.hideView()) { e.preventDefault(); e.stopPropagation(); }
    });
  }
  function show(num) {
    if (!pane || !pane.el.isConnected) return false;
    if (pane.sheet && pane.sheet.num === num && pane.sheet.root.isConnected) return true;
    const a = appOf(current, num);
    if (!a) return false;
    if (detail) CapUI.closeDialog();
    pane.el.innerHTML = `<div class="fiche-pane" id="app-pane" role="region" aria-labelledby="app-pane-title">${sheetHtml(num)}</div>`;
    pane.sheet = makeSheet('pane', num, pane.el.querySelector('.fiche-pane'), pane.el);
    paint(pane.sheet);
    pane.el.scrollTop = 0;
    return true;
  }

  // ---- the same viewer on its own, for Documents: viewer(kind, a, { offer }) opens the pages of `a`'s CV ('cv') or letter
  // ('letter') in a full-screen dialog (#doc-viewer) with « Retour », « Télécharger » and, when `offer` is true,
  // « Ouvrir l'offre » (closes the viewer, then the sheet of `a`). Returns false when there is nothing to show. ----
  function viewer(kind, a, { offer = false } = {}) {
    const v = VIEWS[kind];
    const pages = a && v ? v.pages(a) : [];
    if (!pages.length) return false;
    const extra = offer ? `<button type="button" class="btn btn-soft" data-act="offer">${esc('Ouvrir l\'offre')}</button>` : '';
    const dlg = CapUI.dialog({ id: 'doc-viewer', title: `${v.label} ${a.company ?? ''}`.trim(), html: viewHtml(kind, a, pages, extra, false) });
    dlg.el.querySelector('.dlg-head').remove();
    // the dialog is named by aria-labelledby="doc-viewer-title": a heading kept for assistive technologies only
    dlg.el.querySelector('.dlg-panel').insertAdjacentHTML('afterbegin', `<h2 class="sr-only" id="doc-viewer-title">${esc(`${v.label} ${a.company ?? ''}`.trim())}</h2>`);
    dlg.el.classList.add('dlg-fiche', 'is-cv');
    wireView(dlg.el.querySelector('.cv-view'));
    dlg.el.addEventListener('click', (e) => {
      if (e.target.closest('.cv-back')) { dlg.close(); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'download') downloadView(kind, a, b);
      else if (b.dataset.act === 'offer') { dlg.close(); if (globalThis.CapApp) CapApp.openApp(a.num); }
    });
    dlg.el.querySelector('.cv-back').focus();
    return true;
  }

  // app.js hands it the state on every paint (refresh) and asks it to open an application's sheet (open, a dialog);
  // Offres gives it the pane of its split view (mount) and shows a row there (show; shown() is the row shown, or null).
  globalThis.CapFiche = {
    refresh(state, context) { current = state; ctx = context && typeof context === 'object' ? context : {}; if (detail && !detail.root.isConnected) detail = null; repaint(); },
    open: openDetail,
    viewer,
    mount,
    show,
    shown: () => (pane && pane.sheet && pane.el.isConnected && pane.sheet.root.isConnected ? pane.sheet.num : null),
  };
})();
