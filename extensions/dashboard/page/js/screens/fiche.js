/*
 * The sheet (« fiche ») of one offer, opened from Offres: collapsible blocks in a fixed order (head, lieu, decision,
 * documents, kit, contact, suivi). Head: score and why, salary, age, links. Lieu: the commune, « ville seulement », a
 * Google Maps search. Décision and Documents exist only for an offer with a prepared dossier: « Valider pour envoi », retouche, refusal; the CV and the letter (viewers, downloads, the letter's
 * plain text to copy), the message, the « Pourquoi cette entreprise ? » answer. « ← Retour » or Escape leaves a viewer.
 * kit: the fixed fields and the offer's answers to copy by hand (plain text); contact: the recruiter (LinkedIn link only on an exact LinkedIn host),
 * the invitation note and the message to copy, « J'ai contacté »; suivi: status, next follow-up, « J'ai envoyé », « Préparer le dossier »,
 * « J'ai relancé », the follow-up text to copy, the history, and the status and note requests under « Autre changement ».
 * Two places for the same sheet: a dialog (open, from any tab and on a phone) and, from 900px, the pane next to the
 * Offres list (mount, show). Only one of them holds a sheet at a time (their ids would repeat). Task 10 rewrites it.
 */
(() => {
  'use strict';
  const { contactOf, dossierOf, dossierBadge, pendingFor, pendingHtml, validationOf, expectedOf, cvPages, parisDay } = CapUI.rowParts;
  let current = null; // the last state handed to refresh()
  let detail = null; // { num, dlg }
  const CV_STALE = '<p class="cv-stale small">Ce CV a été modifié depuis son envoi sur le tableau de bord.</p>';
  const LETTER_STALE = '<p class="cv-stale small">Cette lettre a été modifiée depuis son envoi sur le tableau de bord.</p>';
  const CV_MISSING = 'Page indisponible. Elle sera rétablie à la prochaine synchronisation.';
  const NO_PDF = '<p class="muted small cv-note">Le PDF n\'est pas téléchargeable depuis le tableau de bord : demandez-le à Claude dans la session.</p>';
  // The block is offered only for a ready dossier (with its prepared_at, sent with the request), with no retouche asked
  // for (snapshot or pending request), of an application that is (and will stay, given the pending requests) Evaluated.
  function canValidate(a, d, state) {
    if (d.state !== 'pret' || d.retouche_pending || !d.prepared_at) return false;
    if (pendingFor(state, a.num).some((p) => p.type === 'retouche' && p.state === 'pending')) return false;
    return expectedOf(a) === 'Evaluated';
  }
  // The letter is being written (the why is given, the letter is not ready yet): writing it clears any validation, so
  // the candidate validates after reading it.
  // A new answer that replaces Claude's draft sends a written letter back to be rewritten, too.
  const letterPending = (a, d, state) => {
    const whySent = pendingFor(state, a.num).some((p) => p.type === 'why' && p.state === 'pending');
    return (d.letter_state === 'a_completer' && (d.has_why || whySent)) || (d.why_draft !== null && whySent);
  };
  const LETTER_WAIT = '<p class="muted small validate-wait">La lettre est en cours d\'écriture : vous pourrez valider après l\'avoir relue.</p>';
  function validateHtml(v) {
    const { esc } = CapUI;
    if (v.on) {
      const t = v.at ? Date.parse(v.at) : NaN;
      const when = Number.isNaN(t) ? '' : `<span class="muted small validate-date">le ${esc(CapUI.fmtDay(parisDay.format(new Date(t))))}</span>`;
      return `<p class="validate-state"><span class="badge badge-good validated-badge">Validé pour envoi</span>${when}</p>
        <div class="req-row"><button type="button" class="btn btn-soft" id="unvalidate-btn">Annuler la validation</button></div>
        <p class="req-err" id="err-validate" role="alert" hidden></p>`;
    }
    return `<div class="req-row"><button type="button" class="btn btn-acc" id="validate-btn">Valider pour envoi</button></div>
      <p class="muted small validate-help">Sur le Mac, « postule » remplira ce formulaire sans question ; vous cliquerez vous-même sur « Envoyer ».</p>
      <p class="req-err" id="err-validate" role="alert" hidden></p>`;
  }

  const statusChip = (s) => `<span class="status s-${CapUI.tone(s)}">${CapUI.esc(CapUI.statusLabel(s))}</span>`;

  // ---- detail sheet ----
  function historyHtml(a) {
    const ev = [[a.date, 'Évaluée'], [a.applied_on, 'Candidature envoyée'], [a.last_change, `Dernier changement · ${CapUI.statusLabel(a.status)}`]]
      .filter(([d]) => CapUI.isoDay(d)).sort(([x], [y]) => x.localeCompare(y));
    const seen = new Set();
    return ev.filter(([d, t]) => { const k = d + t; if (seen.has(k)) return false; seen.add(k); return true; })
      .map(([d, t]) => `<li><span class="h-day">${CapUI.esc(CapUI.fmtDay(d))}</span><span>${CapUI.esc(t)}</span></li>`).join('');
  }

  const cvOpenBtn = () => `<button type="button" class="btn btn-soft cv-open">${CapUI.ICON.doc}<span>Voir le CV</span></button>`;

  function strategyHtml(s) {
    const { esc } = CapUI;
    const list = (title, items) => (items.length ? `<h4 class="strat-h">${esc(title)}</h4><ul class="strat-list">${items.join('')}</ul>` : '');
    const pair = ([x, y], sep) => `<li><strong>${esc(x)}</strong>${y ? `${sep}${esc(y)}` : ''}</li>`;
    return `<div class="strat">
      ${s.titre_cv ? `<p class="strat-title">${esc(s.titre_cv)}</p>` : ''}
      ${s.angle ? `<p class="strat-angle">${esc(s.angle)}</p>` : ''}
      ${list('Preuves', s.preuves.map(([t, src]) => `<li>${esc(t)}${src ? `<span class="strat-src">Source : ${esc(src)}</span>` : ''}</li>`))}
      ${s.repris.length ? `<h4 class="strat-h">Mots-clés repris</h4><ul class="kw">${s.repris.map((k) => `<li class="chip">${esc(k)}</li>`).join('')}</ul>` : ''}
      ${list('Mots-clés écartés', s.ecartes.map((p) => pair(p, ' : ')))}
      ${list('Écarts', s.ecarts.map((p) => pair(p, ' : ')))}</div>`;
  }

  const WHY_DONE = '<p class="req-done" role="status">Envoyé. Claude écrira la lettre à la prochaine session.</p>';
  const block = (key, title, inner, open = true) => `<details class="fiche-block" data-block="${key}"${open ? ' open' : ''}><summary>${CapUI.esc(title)}</summary><div class="fiche-body">${inner}</div></details>`;
  // an empty block (the kit without anything to copy) keeps its place, hidden
  const placeholder = (key) => `<details class="fiche-block" data-block="${key}" hidden></details>`;

  // Plain text, paragraphs separated by blank lines; counted on what is copied.
  const countWords = (s) => String(s).split(/\s+/).filter(Boolean).length;
  const countChars = (s) => [...String(s)].length;
  function letterTextHtml(text) {
    const { esc } = CapUI;
    text = CapUI.plainText(text);
    const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    return `<div class="msg-box letter-box"><h4 class="strat-h">Texte de la lettre</h4>
      <div class="letter-text">${paras.map((p) => `<p>${esc(p)}</p>`).join('')}</div>
      <p class="muted small letter-count">${esc(CapUI.plural(countWords(text), 'mot', 'mots'))} · ${esc(CapUI.plural(countChars(text), 'caractère', 'caractères'))}</p>
      <div class="req-row"><button type="button" class="btn btn-soft letter-copy">${CapUI.ICON.copy}<span>Copier</span></button></div>
      <p class="req-err" id="err-letter-copy" role="alert" hidden></p></div>`;
  }

  // « Pourquoi cette note » : two strengths then two gaps of the report, cleaned.
  function whyScoreHtml(report) {
    if (!report) return '';
    const { esc } = CapUI;
    const pick = (arr, n) => (Array.isArray(arr) ? arr : []).map(CapUI.cleanBullet).filter(Boolean).slice(0, n);
    const items = [...pick(report.strengths, 2).map((t) => ['good', CapUI.ICON.check, t]), ...pick(report.gaps, 2).map((t) => ['gap', CapUI.ICON.gap, t])];
    if (!items.length) return '';
    return `<p class="fiche-why"><strong>Pourquoi cette note</strong>${items.map(([c, icon, t]) => `<span class="why-item ${c}">${icon}<span>${esc(t)}</span></span>`).join('')}</p>`;
  }

  // The two-step refusal (« Refuser l'offre », then « Confirmer le refus »): in Décision with a dossier, else in Suivi.
  const refuseHtml = () => `<div class="refuse" id="refuse">
        <div class="req-row refuse-ask"><button type="button" class="btn btn-soft" id="refuse-btn">Refuser l'offre</button></div>
        <div class="req-row refuse-confirm" hidden><span class="small">La candidature passera en « ${CapUI.esc(CapUI.statusLabel('Discarded'))} ».</span>
          <span class="refuse-actions"><button type="button" class="btn btn-acc" id="refuse-confirm">Confirmer le refus</button>
          <button type="button" class="btn btn-soft" id="refuse-cancel">Annuler</button></span></div>
        <p class="req-err" id="err-refuse" role="alert" hidden></p></div>`;

  // Décision: the checks, « Valider pour envoi », retouche, refusal.
  function decisionHtml(a, d, state) {
    const { esc } = CapUI;
    return `${d.check_reasons.length ? `<ul class="check-reasons small">${d.check_reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
      ${canValidate(a, d, state) ? `<div class="req validate" id="validate-box" aria-live="polite">${letterPending(a, d, state) ? LETTER_WAIT : validateHtml(validationOf(a.num, d))}</div>` : ''}
      <form class="req" id="form-retouche" novalidate>
        <label for="detail-retouche">Demander une retouche</label>
        <textarea id="detail-retouche" rows="3" maxlength="500" placeholder="Ex. : mettre le projet le plus récent en avant"></textarea>
        <div class="req-row"><span class="muted small">500 caractères au plus</span>
          <button type="submit" class="btn btn-acc" id="retouche-send">Demander la retouche</button></div>
        <p class="req-err" id="err-retouche" role="alert" hidden></p></form>
      ${refuseHtml()}`;
  }

  // Documents: strategy, viewers, downloads, the letter's text, message, why.
  function documentsHtml(a, d, state) {
    const { esc } = CapUI;
    const pend = pendingFor(state, a.num).filter((p) => p.state === 'pending');
    const viewers = [cvPages(a).length ? cvOpenBtn() : '', d.letter_pages.length ? `<button type="button" class="btn btn-soft letter-open">${CapUI.ICON.doc}<span>Voir la lettre</span></button>` : ''].join('');
    const cvUrl = CapUI.blobHref(a.cv_url);
    const dls = [
      cvUrl ? `<button type="button" class="btn btn-soft dl-btn" data-dl="cv">${CapUI.ICON.download}<span>Télécharger le CV (PDF)</span></button>` : '',
      d.letter_url ? `<button type="button" class="btn btn-soft dl-btn" data-dl="letter">${CapUI.ICON.download}<span>Télécharger la lettre (PDF)</span></button>` : '',
    ].join('');
    const askWhy = (d.letter_state === 'a_completer' && !d.has_why) || d.why_draft !== null;
    const whyDraft = d.why_draft !== null ? `<div class="msg-box" id="why-draft"><h4 class="strat-h">Pourquoi cette entreprise ?</h4>
        <p class="muted small">Réponse rédigée par Claude, à partir de votre profil et de ce que l'entreprise publie. Si elle ne vous ressemble pas, remplacez-la : la lettre sera réécrite.</p>
        <p class="msg-text">${esc(d.why_draft)}</p></div>` : '';
    return `<div class="cv-space">
      ${d.strategy ? strategyHtml(d.strategy) : ''}
      ${viewers ? `<div class="detail-links cv-viewers">${viewers}</div>` : ''}
      ${dls ? `<div class="detail-links cv-downloads" hidden>${dls}</div>` : ''}
      ${d.letter_text ? letterTextHtml(d.letter_text) : ''}
      ${d.message ? `<div class="msg-box"><h4 class="strat-h">Message au recruteur</h4><p class="msg-text">${esc(d.message)}</p>
        <div class="req-row"><button type="button" class="btn btn-soft msg-copy">${CapUI.ICON.copy}<span>Copier</span></button></div>
        <p class="req-err" id="err-copy" role="alert" hidden></p></div>` : ''}
      ${whyDraft}
      ${askWhy ? (pend.some((p) => p.type === 'why') ? `<div class="req">${WHY_DONE}</div>` : `<form class="req" id="form-why" novalidate>
        <label for="detail-why">${d.why_draft !== null ? 'Remplacer par votre réponse' : 'Pourquoi cette entreprise ?'}</label>
        <textarea id="detail-why" rows="3" maxlength="500" placeholder="Ce qui vous attire chez elle, en une ou deux phrases"></textarea>
        <div class="req-row"><span class="muted small">Claude s'en sert pour écrire la lettre.</span>
          <button type="submit" class="btn btn-acc" id="why-send">Envoyer</button></div>
        <p class="req-err" id="err-why" role="alert" hidden></p></form>`) : ''}</div>`;
  }

  function headHtml(a, snap, d) {
    const { esc } = CapUI;
    const href = CapUI.safeHref(a.url);
    const cv = cvPages(a).length > 0;
    const report = (snap.reports || []).find((r) => r && r.num === a.report_num && a.report_num != null);
    const salary = typeof a.salary === 'string' ? a.salary.trim() : '';
    const location = typeof a.location === 'string' ? a.location.trim() : '';
    const urg = { overdue: 'en retard', urgent: 'urgente', waiting: 'à venir', cold: 'sans réponse' }[a.followup_urgency] || '';
    const links = [
      href ? `<a class="btn btn-soft" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Voir l'offre</span></a>` : '',
      report && CapUI.reportHtml ? `<button type="button" class="btn btn-soft report-open">${CapUI.ICON.doc}<span>Rapport</span></button>` : '',
      cv && !d ? cvOpenBtn() : '', // with a dossier, « Voir le CV » sits in the Documents
    ].join('');
    return `<p class="detail-role">${esc(a.role)}</p>
      <div class="detail-chips">${statusChip(a.status)}${a.score != null ? `<span class="status s-base">${esc(CapUI.fmtNum(a.score))}/5</span>` : ''}${d ? dossierBadge(d, a) : ''}${CapUI.ageBadge(a)}</div>
      ${whyScoreHtml(report)}
      <dl class="facts">
        ${location ? `<div><dt>Lieu</dt><dd class="fiche-location">${esc(location)}</dd></div>` : ''}
        ${salary ? `<div><dt>Rémunération</dt><dd class="fiche-salary">${esc(salary)}</dd></div>` : ''}
        <div><dt>Envoyée le</dt><dd>${esc(CapUI.fmtDay(a.applied_on))}</dd></div>
        <div><dt>Prochaine relance</dt><dd>${esc(CapUI.fmtDay(a.next_followup))}${urg && CapUI.isoDay(a.next_followup) ? ` · ${esc(urg)}` : ''}</dd></div>
        <div><dt>Clôture de l'offre</dt><dd>${esc(CapUI.fmtDay(a.closes_at))}</dd></div></dl>
      ${links ? `<div class="detail-links">${links}</div>` : ''}
      ${cv && a.cv_stale === true ? CV_STALE : ''}
      ${report && CapUI.reportHtml ? `<details class="report-box"><summary>Résumé du rapport</summary>${CapUI.reportHtml(report)}</details>` : ''}`;
  }

  // ---- Recruteur: the contact found for the offer, its two texts to copy by hand, « J'ai contacté » ----
  const NOTE_MAX = 200, MSG_MAX = 500; // displayed limits: the counter turns orange beyond, nothing is refused
  const dayOfStamp = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : CapUI.fmtDay(parisDay.format(new Date(t))); };
  const contactedHtml = (at) => `<p class="req-done contact-done" role="status" tabindex="-1">Contacté le ${CapUI.esc(dayOfStamp(at) || '—')}</p>`;
  function contactHtml(a, num) {
    const c = contactOf(a);
    if (!c) return '';
    const { esc } = CapUI;
    const sourceHref = CapUI.safeHref(c.source_url), host = CapUI.hostOf(c.source_url);
    const meta = [
      c.title ? `<span class="contact-title">${esc(c.title)}</span>` : '',
      host ? `<span class="contact-source">Source : ${sourceHref ? `<a href="${esc(sourceHref)}" target="_blank" rel="noopener noreferrer">${esc(host)}</a>` : esc(host)}</span>` : '',
      c.found_at && dayOfStamp(c.found_at) ? `<span class="contact-found">Trouvé le ${esc(dayOfStamp(c.found_at))}</span>` : '',
    ].filter(Boolean).join('');
    const link = c.profile_href
      ? `<a class="btn btn-soft contact-profile" href="${esc(c.profile_href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Ouvrir le profil</span></a>`
      : c.search_href ? `<a class="btn btn-soft contact-search" href="${esc(c.search_href)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Chercher sur LinkedIn</span></a>` : '';
    const text = (kind, label, raw, max) => {
      const t = CapUI.plainText(raw);
      if (!t) return '';
      const n = countChars(t);
      return `<div class="kit-single contact-text" data-text="${kind}"><div class="kit-vhead"><h4 class="kit-q strat-h">${esc(label)}</h4><span class="kit-count${n > max ? ' over' : ''}">${n} / ${max}</span>${copyBtn(label)}</div><p class="kit-text">${esc(t)}</p></div>`;
    };
    const at = c.contacted_at || (CapData.pendingOf(num, 'contacte') || {}).at || null;
    return block('contact', 'Recruteur', `<p class="contact-name"><strong>${esc(c.name || 'Contact sans nom')}</strong></p>
      ${meta ? `<p class="muted small contact-meta">${meta}</p>` : ''}
      ${link ? `<div class="detail-links contact-links">${link}</div>` : ''}
      ${text('note', "Note d'invitation", c.note, NOTE_MAX)}${text('message', 'Message après acceptation', c.message, MSG_MAX)}
      <p class="req-err contact-err" role="alert" hidden></p>
      <div class="contact-state">${at ? contactedHtml(at) : `<div class="req-row"><button type="button" class="btn btn-acc" id="contacted-btn">J'ai contacté</button></div><p class="req-err" id="err-contacted" role="alert" hidden></p>`}</div>`);
  }

  function bindContact(dlg, num, showErr) {
    const box = dlg.el.querySelector('[data-block=contact]');
    if (!box) return;
    box.addEventListener('click', async (e) => {
      const btn = e.target.closest('.kit-copy');
      if (!btn || !box.contains(btn)) return;
      const node = btn.closest('.contact-text').querySelector('.kit-text');
      showErr('[data-block=contact] .contact-err', '');
      if (await CapUI.copyText(node.textContent, node)) CapUI.toast('Copié.');
      else showErr('[data-block=contact] .contact-err', CapUI.COPY_FAILED);
    });
    const done = box.querySelector('#contacted-btn');
    if (!done) return;
    done.addEventListener('click', () => inFlight(done, async () => {
      showErr('#err-contacted', '');
      try {
        await CapData.requestContacted(num);
        const at = (CapData.pendingOf(num, 'contacte') || {}).at || new Date().toISOString();
        const state = box.querySelector('.contact-state');
        state.innerHTML = contactedHtml(at);
        state.querySelector('.contact-done').focus();
      } catch (ex) { showErr('#err-contacted', (ex && ex.message) || 'La demande n\'a pas pu être enregistrée.'); }
    }));
  }

  // ---- Suivi: status, history, next follow-up, the three buttons, then the other changes (status, note) ----
  const SENT_ROW = new Set(['Applied', 'Responded', 'Assessment', 'Interview']);
  const PREPARE_DONE = 'Demandé, il sera prêt à la prochaine routine (3 par jour au plus)';
  // Which actions the sheet offers: the status the row will have (pending requests counted) decides.
  function suiviActions(a, snap) {
    const expected = expectedOf(a);
    const pend = (t) => !!CapData.pendingOf(a.num, t);
    const f = (Array.isArray(snap.followups_due) ? snap.followups_due : []).find((x) => x && x.num === a.num && typeof x.text === 'string' && x.text.trim());
    const noDossier = !dossierOf(a);
    const sentPending = a.status === 'Evaluated' && expected === 'Applied';
    return {
      sent: a.status === 'Evaluated' && expected === 'Evaluated', sentDone: sentPending,
      refuse: a.status === 'Evaluated' && expected === 'Evaluated' && noDossier, // with a dossier, « Refuser » sits in Décision
      relance: SENT_ROW.has(a.status) && SENT_ROW.has(expected) && !pend('relance'), relanceDone: pend('relance'),
      prepare: a.status === 'Evaluated' && expected === 'Evaluated' && noDossier && !a.prep_requested_at && !pend('preparer'),
      prepareDone: a.status === 'Evaluated' && noDossier && (!!a.prep_requested_at || pend('preparer')),
      followup: f ? CapUI.plainText(f.text) : '',
    };
  }
  const SENT_DONE = '<p class="req-done sent-done" role="status" tabindex="-1">Envoi enregistré</p>';
  const RELANCE_DONE = '<p class="req-done relance-done" role="status" tabindex="-1">Relance enregistrée</p>';
  const PREPARE_DONE_HTML = `<p class="req-done prepare-done" role="status" tabindex="-1">${PREPARE_DONE}</p>`;
  const actionRow = (act, id, label, cls = 'btn-acc') => `<div class="suivi-act" data-act="${act}"><div class="req-row"><button type="button" class="btn ${cls}" id="${id}">${label}</button></div><p class="req-err" id="err-${act}" role="alert" hidden></p></div>`;

  function suiviHtml(a, snap) {
    const { esc } = CapUI;
    const x = suiviActions(a, snap);
    const urg = { overdue: 'en retard', urgent: 'urgente', waiting: 'à venir', cold: 'sans réponse' }[a.followup_urgency] || '';
    const opts = CapUI.STATUSES.map((s) => `<option value="${s}"${s === a.status ? ' selected' : ''}>${esc(CapUI.statusLabel(s))} (${s})</option>`).join('');
    const actions = [
      x.sent ? actionRow('sent', 'sent-btn', "J'ai envoyé") : x.sentDone ? `<div class="suivi-act" data-act="sent">${SENT_DONE}</div>` : '',
      x.prepare ? actionRow('prepare', 'prepare-btn', 'Préparer le dossier', 'btn-soft') : x.prepareDone ? `<div class="suivi-act" data-act="prepare">${PREPARE_DONE_HTML}</div>` : '',
      x.refuse ? refuseHtml() : '',
      x.relance ? actionRow('relance', 'relance-btn', "J'ai relancé") : x.relanceDone ? `<div class="suivi-act" data-act="relance">${RELANCE_DONE}</div>` : '',
    ].join('');
    const follow = x.followup ? `<div class="followup-box"><p class="muted small">Texte de relance proposé</p><p class="msg-text followup-text">${esc(x.followup)}</p>
        <div class="req-row"><button type="button" class="btn btn-soft followup-copy">${CapUI.ICON.copy}<span>Copier</span></button></div>
        <p class="req-err" role="alert" hidden></p></div>` : '';
    const html = `<p class="suivi-line">${statusChip(a.status)}<span class="muted small suivi-next">Prochaine relance : ${esc(CapUI.fmtDay(a.next_followup))}${urg && CapUI.isoDay(a.next_followup) ? ` · ${esc(urg)}` : ''}</span></p>
      ${actions ? `<div class="suivi-actions">${actions}</div>` : ''}${follow}
      <h3 class="sub-title">Historique</h3><ol class="history">${historyHtml(a) || '<li class="muted">Pas encore d\'historique.</li>'}</ol>
      <div id="detail-pending" class="detail-pending"></div>
      <details class="suivi-other"><summary>Autre changement</summary>
      <form class="req" id="form-status" novalidate>
        <label for="detail-status">Changer le statut</label>
        <div class="req-row"><select id="detail-status">${opts}</select>
          <button type="submit" class="btn btn-acc" id="detail-status-send">Demander</button></div>
        <p class="req-err" id="err-status" role="alert" hidden></p></form>
      <form class="req" id="form-note" novalidate>
        <label for="detail-note">Ajouter une note</label>
        <textarea id="detail-note" rows="3" maxlength="500" placeholder="Ex. : relancer après le salon"></textarea>
        <div class="req-row"><span class="muted small" id="note-left">500 caractères au plus</span>
          <button type="submit" class="btn btn-acc" id="detail-note-send">Ajouter la note</button></div>
        <p class="req-err" id="err-note" role="alert" hidden></p></form></details>
      <p class="muted small">Claude applique ces demandes à la prochaine session career-ops.</p>`;
    return { html, open: actions !== '' || !!x.followup }; // a confirmation (Envoi enregistré...) opens it too
  }

  function bindSuivi(dlg, a, num, showErr) {
    const box = dlg.el.querySelector('[data-block=suivi]');
    const act = (name, id, done, run) => {
      const btn = box.querySelector(id);
      if (!btn) return;
      btn.addEventListener('click', () => inFlight(btn, async () => {
        showErr(`#err-${name}`, '');
        try {
          await run();
          const wrap = box.querySelector(`[data-act=${name}]`);
          wrap.innerHTML = done;
          wrap.querySelector('.req-done').focus();
        } catch (ex) { showErr(`#err-${name}`, (ex && ex.message) || 'La demande n\'a pas pu être enregistrée.'); }
      }));
    };
    act('sent', '#sent-btn', SENT_DONE, () => CapData.requestStatus(num, 'Applied'));
    act('prepare', '#prepare-btn', PREPARE_DONE_HTML, () => CapData.requestPrepare(num));
    act('relance', '#relance-btn', RELANCE_DONE, () => CapData.requestRelance(num));
    const fcopy = box.querySelector('.followup-copy');
    if (fcopy) fcopy.addEventListener('click', async () => {
      const err = box.querySelector('.followup-box .req-err'), node = box.querySelector('.followup-text');
      err.hidden = true;
      if (await CapUI.copyText(node.textContent, node)) CapUI.toast('Relance copiée.');
      else { err.textContent = CapUI.COPY_FAILED; err.hidden = false; }
    });
  }

  // ---- Kit: the values the candidate copies, one by one, into the application form ----
  const SHORT_MAX = 250, STD_MAX = 500; // displayed limits: the counter turns orange beyond, nothing is refused
  const KIT_SEND = 'Ne cliquez pas sur Envoyer avant d\'avoir relu';
  const KIT_ATS = 'Workday / SmartRecruiters remplissent votre parcours depuis le CV : relisez chaque champ';
  const copyBtn = (what) => `<button type="button" class="btn btn-soft kit-copy" aria-label="${CapUI.esc(`Copier : ${what}`)}">${CapUI.ICON.copy}<span>Copier</span></button>`;
  function kitHtml(a, snap, d) {
    const { esc } = CapUI;
    const kit = (Array.isArray(snap.kit) ? snap.kit : []).filter((k) => k && typeof k === 'object' && typeof k.label === 'string' && k.value != null && String(k.value).trim() !== '');
    const row = (label, value) => `<li class="kit-row"><span class="kit-label">${esc(label)}</span><span class="kit-value kit-text">${esc(value)}</span>${copyBtn(label)}</li>`;
    const fixed = kit.length ? `<section class="kit-fixed"><h4 class="strat-h">Champs fixes</h4><ul class="kit-rows">${kit.map((k) => row(k.label, String(k.value))).join('')}</ul></section>` : '';
    const answers = d ? d.answers : [];
    const version = (kind, label, text, max) => {
      const n = countChars(CapUI.plainText(text));
      return `<div class="kit-version" data-version="${kind}"><div class="kit-vhead"><span class="kit-vlabel">${label}</span><span class="kit-count${n > max ? ' over' : ''}">${n} / ${max}</span>${copyBtn(`${label}`)}</div><p class="kit-text">${esc(CapUI.plainText(text))}</p></div>`;
    };
    const answer = (x) => `<div class="kit-answer"><p class="kit-q">${esc(x.q)}</p>${x.a_short ? version('short', 'Courte', x.a_short, SHORT_MAX) : ''}${version('standard', 'Standard', x.a, STD_MAX)}</div>`;
    const ann = answers.filter((x) => x.origin === 'annonce'), other = answers.filter((x) => x.origin !== 'annonce');
    const single = (cls, title, text) => `<div class="kit-single ${cls}"><div class="kit-vhead"><h4 class="kit-q strat-h">${esc(title)}</h4>${copyBtn(title)}</div><p class="kit-text">${esc(CapUI.plainText(text))}</p></div>`;
    const salary = kit.filter((k) => k.key === 'salary_digits' || k.key === 'salary_sentence');
    const parts = [
      ann.length ? `<div class="kit-ann"><h4 class="strat-h">Questions de l'annonce</h4>${ann.map(answer).join('')}</div>` : '',
      other.length ? `<div class="kit-std">${ann.length ? '<h4 class="strat-h">Autres questions</h4>' : ''}${other.map(answer).join('')}</div>` : '',
      d && d.source_choice ? `<div class="kit-source kit-single"><div class="kit-vhead"><p class="kit-q">Comment avez-vous connu ce poste ?</p>${copyBtn('Comment avez-vous connu ce poste ?')}</div><p class="kit-text">${esc(CapUI.plainText(d.source_choice))}</p></div>` : '',
      d && d.message ? single('kit-message', 'Message au recruteur', d.message) : '',
      salary.length ? `<div class="kit-salary"><h4 class="strat-h">Prétention salariale</h4>${salary.map((k) => `<div class="kit-single"><div class="kit-vhead"><span class="kit-label">${esc(k.label)}</span>${copyBtn(k.label)}</div><p class="kit-text">${esc(String(k.value))}</p></div>`).join('')}</div>` : '',
    ].join('');
    if (!fixed && !parts) return placeholder('kit');
    const ats = a.ats === 'workday' || a.ats === 'smartrecruiters' ? `<p class="kit-alert kit-alert-ats" role="note">${esc(KIT_ATS)}</p>` : '';
    return block('kit', 'Kit de copier-coller', `<p class="kit-alert kit-alert-send" role="note">${esc(KIT_SEND)}</p>${ats}${fixed}${parts ? `<div class="kit-offer">${parts}</div>` : ''}<p class="req-err" id="err-kit-copy" role="alert" hidden></p>`);
  }

  // Each « Copier » of the kit copies the plain text of its neighbour value; a refused clipboard selects that text.
  function bindKit(dlg, showErr) {
    const kit = dlg.el.querySelector('[data-block=kit]');
    if (!kit) return;
    kit.addEventListener('click', async (e) => {
      const btn = e.target.closest('.kit-copy');
      if (!btn || !kit.contains(btn)) return;
      const node = btn.closest('.kit-row, .kit-version, .kit-single').querySelector('.kit-text');
      showErr('#err-kit-copy', '');
      // fixed values (rows, salary) are copied as they are; the offer's texts are already plain on screen
      if (await CapUI.copyText(node.textContent, node)) CapUI.toast('Copié.');
      else showErr('#err-kit-copy', CapUI.COPY_FAILED);
    });
  }

  // ---- Lieu de travail: the commune of the offer (the snapshot has no street address and, in delivery 1, no distance),
  // « ville seulement », and a Google Maps search on it. No commune, no block.
  function lieuHtml(a) {
    const commune = typeof a.commune === 'string' ? a.commune.trim() : '';
    if (!commune) return '';
    const { esc } = CapUI;
    const maps = CapUI.safeHref(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(commune)}`);
    return block('lieu', 'Lieu de travail', `<p class="lieu-line"><strong class="lieu-commune">${esc(commune)}</strong><span class="muted small lieu-note">ville seulement</span></p>
      ${maps ? `<div class="detail-links"><a class="btn btn-soft lieu-maps" href="${esc(maps)}" target="_blank" rel="noopener noreferrer">${CapUI.ICON.link}<span>Voir dans Google Maps</span></a></div>` : ''}`);
  }

  // The blocks, in order: head, lieu, decision, documents, kit, contact, suivi. An offer without a dossier has no
  // decision and no documents; one without a commune no lieu.
  function detailHtml(a, snap, state) {
    const d = dossierOf(a);
    return `<div class="detail-main">
      ${block('head', 'Offre', headHtml(a, snap, d))}${lieuHtml(a)}
      ${d ? block('decision', 'Décision', decisionHtml(a, d, state)) : ''}
      ${d ? block('documents', 'Documents', documentsHtml(a, d, state)) : ''}
      ${kitHtml(a, snap, d)}${contactHtml(a, a.num)}
      ${(() => { const v = suiviHtml(a, snap); return block('suivi', 'Suivi', v.html, v.open); })()}</div>`;
  }

  // The two page viewers of the sheet: the CV, and the letter of a prepared dossier.
  const VIEWS = {
    cv: { label: 'CV', opener: '.cv-open', pages: (a) => cvPages(a), stale: (a) => (a.cv_stale === true ? CV_STALE : '') },
    letter: { label: 'Lettre', opener: '.letter-open', pages: (a) => (dossierOf(a) ? dossierOf(a).letter_pages : []), stale: (a) => (dossierOf(a) && dossierOf(a).letter_stale ? LETTER_STALE : '') },
  };

  // A viewer, inside the detail sheet: one image per page, as wide as the sheet (A4 aspect reserved before load).
  // The « not downloadable » note only where this host cannot save files.
  function viewHtml(kind, a, pages) {
    const { esc } = CapUI;
    const v = VIEWS[kind];
    const n = pages.length;
    return `<div class="cv-view" data-view="${kind}">
      <div class="cv-bar"><button type="button" class="btn btn-soft cv-back"><span><span aria-hidden="true">← </span>Retour</span></button>
        <span class="muted small">${esc(CapUI.plural(n, 'page', 'pages'))}</span></div>
      ${v.stale(a)}
      <div class="cv-pages">${pages.map((src, i) => `<figure class="cv-page"><img src="${esc(src)}" alt="${v.label} — page ${i + 1} sur ${n}" width="1240" height="1754" loading="lazy" decoding="async"></figure>`).join('')}</div>
      ${CapUI.canDownload() === true ? '' : NO_PDF}</div>`;
  }

  // The pending requests of the open sheet (dialog) and of the sheet shown in the pane, refreshed in place.
  function refreshDetail(state) {
    const fill = (el, num) => {
      const box = el.querySelector('#detail-pending');
      const html = pendingHtml(pendingFor(state, num));
      if (box && box.innerHTML !== html) box.innerHTML = html;
    };
    if (detail && !detail.dlg.el.isConnected) detail = null;
    if (detail) fill(detail.dlg.el, detail.num);
    if (pane && pane.sheet && pane.sheet.el.isConnected) fill(pane.sheet.el, pane.num);
  }

  // ---- the pane of the split view (Offres from 900px): the same sheet, in a column next to the list ----
  // Until Task 10 rewrites the sheet. mount(el) gives the pane its element (a new element starts empty); show(num)
  // fills it with that application's sheet (kept as is when it already shows it, so a field being typed survives).
  let pane = null; // { el, num, sheet: {el, body} | null }
  const PANE_EMPTY = '<div class="pane-empty"><p>Choisis une offre dans la liste.</p></div>';
  function paneEmpty() {
    if (!pane) return;
    pane.num = null;
    pane.sheet = null;
    pane.el.innerHTML = PANE_EMPTY;
  }
  function mount(el) {
    if (!(el instanceof Element)) return;
    if (pane && pane.el === el) return;
    pane = { el, num: null, sheet: null };
    paneEmpty();
  }
  function show(num) {
    if (!pane || !pane.el.isConnected) return false;
    if (pane.num === num && pane.sheet && pane.el.contains(pane.sheet.el)) return true;
    const st = current;
    const a = st && st.snapshot && (st.snapshot.apps || []).find((x) => x.num === num);
    if (!a) return false;
    if (detail) CapUI.closeDialog(); // one sheet at a time: the dialog's ids would repeat the pane's
    const title = CapUI.companyLabel(a);
    pane.el.innerHTML = `<div class="fiche-pane" id="app-pane" role="region" aria-labelledby="app-pane-title">
      <div class="dlg-panel pane-panel"><header class="dlg-head pane-head"><h2 class="dlg-title pane-title" id="app-pane-title"></h2></header>
      <div class="dlg-body">${detailHtml(a, st.snapshot, st)}</div></div></div>`;
    const el = pane.el.querySelector('.fiche-pane');
    el.querySelector('.pane-title').textContent = title;
    pane.num = num;
    pane.sheet = { el, body: el.querySelector('.dlg-body') };
    refreshDetail(st);
    bindSheet(pane.sheet, a, num, title);
    pane.el.scrollTop = 0;
    return true;
  }

  // The Espace CV's controls: downloads (only where the host can save files), copy, why, retouche, two-step refusal.
  // Runs one request with its button disabled: a second click (or Return) while it is in flight does nothing.
  // The button is enabled again afterwards when it is still on the page (a failure leaves the form in place).
  async function inFlight(btn, run) {
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try { await run(); } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        if (document.activeElement === document.body && !btn.closest('[hidden]')) btn.focus();
      }
    }
  }

  function bindDossier(dlg, a, num, showErr) {
    const space = dlg.el; // Décision and Documents exist only with a dossier
    const d = dossierOf(a);
    if (!d) return;
    const dlRow = space.querySelector('.cv-downloads');
    if (dlRow) {
      CapUI.downloads().then((ns) => { if (!ns) dlRow.remove(); else dlRow.hidden = false; });
      const company = String(a.company ?? '');
      const target = { cv: () => [a.cv_url, CapUI.pdfName('CV', company)], letter: () => [d.letter_url, CapUI.pdfName('Lettre', company)] };
      dlRow.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-dl]');
        if (!btn) return;
        const res = await CapUI.downloadAsset(...target[btn.dataset.dl]());
        if (res === 'unavailable') dlRow.remove();
      });
    }

    const lcopy = space.querySelector('.letter-copy');
    if (lcopy) {
      lcopy.addEventListener('click', async () => {
        showErr('#err-letter-copy', '');
        if (await CapUI.copyText(CapUI.plainText(d.letter_text), space.querySelector('.letter-text'))) CapUI.toast('Lettre copiée.');
        else showErr('#err-letter-copy', CapUI.COPY_FAILED);
      });
    }

    const copy = space.querySelector('.msg-copy');
    if (copy) {
      copy.addEventListener('click', async () => {
        showErr('#err-copy', '');
        if (await CapUI.copyText(CapUI.plainText(d.message), space.querySelector('.msg-text'))) CapUI.toast('Message copié.');
        else showErr('#err-copy', CapUI.COPY_FAILED);
      });
    }

    // why / retouche: one line of text each; once written, the form gives way to « Envoyé. … »
    const textForm = (form, field, err, send, done) => {
      if (!form) return;
      const btn = form.querySelector('button[type=submit]');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        inFlight(btn, async () => {
          showErr(err, '');
          try {
            await send(num, form.querySelector(field).value);
            form.innerHTML = `<p class="req-done" role="status" tabindex="-1">${CapUI.esc(done)}</p>`;
            form.querySelector('.req-done').focus();
          } catch (ex) { showErr(err, (ex && ex.message) || 'La demande n\'a pas pu être enregistrée.'); }
        });
      });
    };
    // once the why is sent, the letter is on its way: « Valider pour envoi » waits for it
    textForm(space.querySelector('#form-why'), '#detail-why', '#err-why', (...args) => CapData.requestWhy(...args).then(() => {
      const box = space.querySelector('#validate-box');
      if (box) box.innerHTML = LETTER_WAIT;
    }), 'Envoyé. Claude écrira la lettre à la prochaine session.');
    // a retouche asked for sends the dossier back to a_refaire: it can no longer be validated as it is
    textForm(space.querySelector('#form-retouche'), '#detail-retouche', '#err-retouche', (...args) => CapData.requestRetouche(...args).then(() => {
      const box = space.querySelector('#validate-box');
      if (box) box.remove();
    }), 'Envoyé. Claude fera la retouche à la prochaine session.');

    // « Valider pour envoi » / « Annuler la validation »: one request each; the block (and the header badge) show the
    // new state at once, before the listener delivers the request.
    const vbox = space.querySelector('#validate-box');
    if (vbox) {
      vbox.addEventListener('click', (e) => {
        const btn = e.target.closest('#validate-btn, #unvalidate-btn');
        if (!btn) return;
        const on = btn.id === 'validate-btn';
        inFlight(btn, async () => {
          showErr('#err-validate', '');
          try {
            await (on ? CapData.requestValidate(num, d.prepared_at) : CapData.requestUnvalidate(num));
            vbox.innerHTML = validateHtml(validationOf(num, d));
            const badge = space.querySelector('[data-block=head] .dossier-badge');
            if (badge) badge.outerHTML = dossierBadge(d, a);
            vbox.querySelector('button').focus();
          } catch (ex) { showErr('#err-validate', (ex && ex.message) || 'La demande n\'a pas pu être enregistrée.'); }
        });
      });
    }

  }

  // The two-step refusal, in Décision (with a dossier) or in Suivi (an Evaluated row without one).
  function bindRefuse(dlg, a, num, showErr) {
    const space = dlg.el;
    // A first click asks for confirmation in place; « Confirmer le refus » asks for Discarded.
    const refuse = space.querySelector('#refuse');
    if (!refuse) return;
    const ask = refuse.querySelector('.refuse-ask'), confirmRow = refuse.querySelector('.refuse-confirm');
    const step = (confirming) => { ask.hidden = confirming; confirmRow.hidden = !confirming; };
    refuse.querySelector('#refuse-btn').addEventListener('click', () => { showErr('#err-refuse', ''); step(true); refuse.querySelector('#refuse-cancel').focus(); });
    refuse.querySelector('#refuse-cancel').addEventListener('click', () => { step(false); refuse.querySelector('#refuse-btn').focus(); });
    const confirmBtn = refuse.querySelector('#refuse-confirm');
    confirmBtn.addEventListener('click', () => inFlight(confirmBtn, async () => {
      const expected = (CapData.expectedStatus && CapData.expectedStatus(num)) || a.status;
      if (expected === 'Discarded') { step(false); showErr('#err-refuse', a.status === 'Discarded' ? 'C\'est déjà le statut actuel.' : 'Ce statut est déjà demandé.'); return; }
      try {
        await CapData.requestStatus(num, 'Discarded');
        refuse.innerHTML = '<p class="req-done" role="status" tabindex="-1">Refus demandé : Claude l\'appliquera à la prochaine session.</p>';
        refuse.querySelector('.req-done').focus();
      } catch (err) { step(false); showErr('#err-refuse', (err && err.message) || 'La demande n\'a pas pu être enregistrée.'); }
    }));
  }

  function openDetail(num) {
    const st = current;
    const a = st && st.snapshot && (st.snapshot.apps || []).find((x) => x.num === num);
    if (!a) return;
    // the pane (split view) and the dialog never hold the same sheet's ids at once
    if (pane && pane.num != null) paneEmpty();
    const title = CapUI.companyLabel(a);
    let hide = () => false;
    const dlg = CapUI.dialog({ id: 'app-detail', title, html: detailHtml(a, st.snapshot, st), onClose: () => { detail = null; }, onEscape: () => hide() });
    detail = { num, dlg };
    refreshDetail(st);
    hide = bindSheet(dlg, a, num, title);
  }

  // Binds the sheet's controls inside `dlg` ({el, body}: the dialog, or the pane of the split view). Returns hideView
  // (true when a viewer was shown and is now hidden).
  function bindSheet(dlg, a, num, title) {
    const main = dlg.el.querySelector('.detail-main');
    const panel = dlg.el.querySelector('.dlg-panel');
    const titleEl = dlg.el.querySelector('.dlg-title');
    const views = {};
    let shown = null, scrollBack = 0;
    function showView(kind) {
      const pages = VIEWS[kind].pages(a);
      if (!pages.length) return;
      let view = views[kind];
      if (!view) {
        dlg.body.insertAdjacentHTML('beforeend', viewHtml(kind, a, pages));
        view = views[kind] = dlg.body.querySelector(`.cv-view[data-view="${kind}"]`);
        view.querySelector('.cv-back').addEventListener('click', hideView);
        // error does not bubble: listen in the capture phase; the page keeps its place in the stack, as a message
        view.addEventListener('error', (e) => {
          const img = e.target;
          if (!(img instanceof HTMLImageElement) || !img.closest('.cv-page')) return;
          const msg = document.createElement('p');
          msg.className = 'cv-missing';
          msg.textContent = CV_MISSING;
          img.closest('.cv-page').classList.add('is-missing');
          img.replaceWith(msg);
        }, true);
      }
      scrollBack = panel.scrollTop;
      main.hidden = true;
      view.hidden = false;
      shown = kind;
      dlg.el.classList.add('is-cv');
      titleEl.textContent = `${VIEWS[kind].label} — ${title}`;
      panel.scrollTop = 0;
      view.querySelector('.cv-back').focus();
    }
    function hideView() {
      const view = shown && views[shown];
      if (!view || view.hidden) return false;
      view.hidden = true;
      main.hidden = false;
      dlg.el.classList.remove('is-cv');
      titleEl.textContent = title;
      panel.scrollTop = scrollBack;
      const btn = main.querySelector(VIEWS[shown].opener);
      shown = null;
      if (btn) btn.focus();
      return true;
    }
    for (const kind of Object.keys(VIEWS)) {
      const btn = main.querySelector(VIEWS[kind].opener);
      if (btn) btn.addEventListener('click', () => showView(kind));
    }
    // « Rapport »: opens the report summary of the head block, in the sheet
    const rep = main.querySelector('.report-open');
    if (rep) rep.addEventListener('click', () => { const box = main.querySelector('.report-box'); if (box) { box.open = true; box.querySelector('summary').focus(); } });
    const showErr = (id, msg) => { const e = dlg.el.querySelector(id); e.textContent = msg; e.hidden = !msg; };
    bindDossier(dlg, a, num, showErr);
    bindRefuse(dlg, a, num, showErr);
    bindKit(dlg, showErr);
    bindContact(dlg, num, showErr);
    bindSuivi(dlg, a, num, showErr);
    const statusBtn = dlg.el.querySelector('#detail-status-send');
    dlg.el.querySelector('#form-status').addEventListener('submit', (e) => {
      e.preventDefault();
      inFlight(statusBtn, async () => {
        const to = dlg.el.querySelector('#detail-status').value;
        const expected = (CapData.expectedStatus && CapData.expectedStatus(num)) || a.status; // a pending request counts
        if (to === expected) { showErr('#err-status', to === a.status ? 'C\'est déjà le statut actuel.' : 'Ce statut est déjà demandé.'); return; }
        showErr('#err-status', '');
        try { await CapData.requestStatus(num, to); CapUI.toast('Demande enregistrée : Claude l\'appliquera à la prochaine session.'); }
        catch (err) { showErr('#err-status', (err && err.message) || 'La demande n\'a pas pu être enregistrée.'); }
      });
    });
    const ta = dlg.el.querySelector('#detail-note');
    const left = dlg.el.querySelector('#note-left');
    const LEFT0 = left.textContent;
    ta.addEventListener('input', () => { left.textContent = `${500 - ta.value.length} caractères restants`; });
    const noteBtn = dlg.el.querySelector('#detail-note-send');
    dlg.el.querySelector('#form-note').addEventListener('submit', (e) => {
      e.preventDefault();
      inFlight(noteBtn, async () => {
        showErr('#err-note', '');
        try { await CapData.requestNote(num, ta.value); ta.value = ''; left.textContent = LEFT0; CapUI.toast('Note enregistrée : Claude l\'ajoutera à la prochaine session.'); }
        catch (err) { showErr('#err-note', (err && err.message) || 'La note n\'a pas pu être enregistrée.'); }
      });
    });
    return hideView;
  }

  // Report summary (the head block's « Résumé du rapport »; Candidatures may share it through CapUI.reportHtml).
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

  // app.js hands it the state on every paint (refresh) and asks it to open an application's sheet (open, a dialog);
  // Offres gives it the pane of its split view (mount) and shows a row there (show; shown() is the row shown, or null).
  globalThis.CapFiche = {
    refresh(state) { current = state; refreshDetail(state); },
    open: openDetail,
    mount,
    show,
    shown: () => (pane && pane.sheet && pane.el.isConnected ? pane.num : null),
  };
})();
