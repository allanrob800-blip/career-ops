/*
 * CapUI: escaping, safe links, Paris dates, short notices, in-page dialog,
 * and the loading / empty / unavailable gate shared by every screen. Classic script.
 * Every value read from the db or from Outlook is untrusted: build markup only through esc() and safeHref().
 */
(() => {
  'use strict';
  const TZ = 'Europe/Paris';
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

  // https:// only; returns the normalized href or null.
  function safeHref(url) {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url.trim())) return null;
    try { const u = new URL(url.trim()); return u.protocol === 'https:' && u.hostname ? u.href : null; } catch { return null; }
  }
  // An asset served by the platform (a CV page image): exactly /_blob/<asset id>, nothing else. Returns it or null.
  const blobHref = (v) => (typeof v === 'string' && /^\/_blob\/[A-Za-z0-9_-]{8,128}$/.test(v) ? v : null);
  const hostOf = (url) => { const h = safeHref(url); return h ? new URL(h).hostname.replace(/^www\./, '') : null; };
  // The company of an application as shown in a title or a row: an agency offer (company unknown, « ? ») reads « ? via X ».
  const companyLabel = (a) => (a && a.company === '?' ? `? via ${(typeof a.via === 'string' && a.via.trim()) || 'un cabinet'}` : (a && typeof a.company === 'string' && a.company.trim()) || 'Entreprise non précisée');
  const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  // ---- statuses ----
  const STATUSES = ['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP'];
  const LABEL = {
    Evaluated: 'Évaluée', Speculative: 'Spontanée', Applied: 'Envoyée', Responded: 'Réponse reçue', Assessment: 'Exercice',
    Interview: 'Entretien', Offer: 'Offre', Hired: 'Embauche', Rejected: 'Refusée', Discarded: 'Abandonnée', SKIP: 'Écartée',
  };
  const statusLabel = (s) => LABEL[s] || String(s ?? '');
  const SENT = new Set(['Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired']);
  const CLOSED = new Set(['Rejected', 'Discarded', 'SKIP', 'Hired']);
  const tone = (s) => (s === 'Offer' || s === 'Hired' ? 'good' : s === 'Interview' || s === 'Assessment' || s === 'Responded' ? 'acc' : CLOSED.has(s) ? 'off' : 'base');
  // ---- Paris dates (ISO day strings 'YYYY-MM-DD') ----
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });
  const today = () => dayFmt.format(new Date());
  const parisHour = () => parseInt(hourFmt.format(new Date()), 10);
  const isoDay = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const noon = (iso) => new Date(`${iso}T12:00:00Z`);
  function addDays(iso, n) { const d = noon(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  const daysBetween = (a, b) => Math.round((noon(b) - noon(a)) / 86400000);
  const fDay = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const fLong = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  const fTime = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const fmtDay = (iso) => (isoDay(iso) ? fDay.format(noon(iso)) : '—');
  const fmtLong = (iso) => (isoDay(iso) ? fLong.format(noon(iso)) : '—');
  function fmtStamp(ts) { const t = Date.parse(ts); if (Number.isNaN(t)) return '—'; const d = new Date(t); return `${fDay.format(noon(dayFmt.format(d)))} à ${fTime.format(d)}`; }

  const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
  const fmtNum = (n) => (n == null || Number.isNaN(n) ? '—' : nf.format(n));
  const fmtPct = (n) => (n == null ? '—' : `${nf.format(n)} %`);
  const plural = (n, one, many) => `${fmtNum(n)} ${n > 1 ? many : one}`;

  // ---- motion ----
  const mq = globalThis.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => !!(mq && mq.matches) || document.documentElement.dataset.motion === 'reduce';

  // ---- short notices ----
  function toast(msg, kind = 'info') {
    let host = document.getElementById('toasts');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toasts';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      document.body.append(host);
    }
    const t = document.createElement('div');
    t.className = `toast toast-${kind === 'error' ? 'error' : 'info'}`;
    t.textContent = msg;
    host.append(t);
    setTimeout(() => t.remove(), 3600);
  }

  // ---- in-page dialog (no alert/confirm/prompt) ----
  let current = null;
  const FOCUSABLE = 'a[href], button:not([disabled]), select, textarea, input, [tabindex]:not([tabindex="-1"])';
  // Keeps Tab / Shift+Tab inside `box` (dialog, « Plus » sheet). Returns true when it handled the key.
  function trapTab(box, e) {
    if (e.key !== 'Tab') return false;
    const f = [...box.querySelectorAll(FOCUSABLE)].filter((n) => !n.closest('[hidden]') && n.getClientRects().length);
    if (!f.length) { e.preventDefault(); return true; }
    const first = f[0], last = f[f.length - 1], a = document.activeElement;
    if (!box.contains(a)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
    return true;
  }

  // onEscape: called first on Escape; returning true keeps the dialog open (e.g. a sub-view going back a level).
  function dialog({ title, html = '', id = 'cap-dialog', onClose, onEscape } = {}) {
    closeDialog();
    const back = document.activeElement;
    const el = document.createElement('div');
    el.className = 'dlg';
    el.id = id;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', `${id}-title`);
    el.innerHTML = `<div class="dlg-scrim" data-dlg-close></div>
      <div class="dlg-wrap"><div class="dlg-panel">
        <header class="dlg-head"><h2 id="${esc(id)}-title" class="dlg-title"></h2>
          <button type="button" class="icon-btn" data-dlg-close aria-label="Fermer"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header>
        <div class="dlg-body">${html}</div></div></div>`;
    el.querySelector('.dlg-title').textContent = title || '';
    const close = () => {
      if (current !== api) return;
      current = null;
      document.removeEventListener('keydown', onKey, true);
      el.remove();
      if (onClose) try { onClose(); } catch (e) { console.error(e); }
      if (back && back.isConnected && typeof back.focus === 'function') back.focus();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        let kept = false;
        if (onEscape) try { kept = onEscape() === true; } catch (err) { console.error(err); }
        if (!kept) close();
        return;
      }
      trapTab(el, e);
    };
    el.addEventListener('click', (e) => { if (e.target.closest('[data-dlg-close]')) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(el);
    const api = { el, body: el.querySelector('.dlg-body'), close };
    current = api;
    el.querySelector('.dlg-head .icon-btn').focus();
    return api;
  }
  function closeDialog() { if (current) current.close(); }

  // ---- PDF downloads (platform `downloads` capability; null where the host cannot save files) ----
  let dlReady = null; // Promise<namespace|null>, asked once
  let dlNs; // undefined until known, then the namespace or null
  function downloads() {
    if (!dlReady) {
      dlReady = (async () => {
        let ns = null;
        try { ns = globalThis.claude ? await globalThis.claude.use('downloads') : null; } catch { ns = null; }
        dlNs = ns && typeof ns.save === 'function' ? ns : null;
        return dlNs;
      })();
    }
    return dlReady;
  }
  const canDownload = () => (dlNs === undefined ? null : !!dlNs); // null while unknown
  const DL_MSG = {
    declined: 'Téléchargement annulé.',
    unavailable: 'Téléchargement impossible ici : ouvrez le tableau de bord dans un navigateur.',
    busy: 'Un téléchargement est déjà en cours.',
    error: 'Téléchargement impossible.',
  };
  const DL_UNAVAILABLE = new Set(['host_unavailable', 'unavailable', 'not_granted']);
  // [A-Za-z0-9-] only (accents stripped, other runs become one hyphen), at most `max` characters; '' when nothing is left.
  function safeSlug(s, max) {
    const plain = String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return plain.replace(/[^A-Za-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-/, '').slice(0, max).replace(/-$/, '');
  }
  // « CV-Acme.pdf »: the prefix, then the company reduced to [A-Za-z0-9-] (at most 60 characters).
  const pdfName = (prefix, company) => `${prefix}-${safeSlug(company, 60) || 'candidature'}.pdf`;
  const safePdf = (name) => `${safeSlug(String(name ?? '').replace(/\.pdf$/i, ''), 100) || 'document'}.pdf`;
  let dlBusy = false;
  // Saves the PDF served at `url` (exactly /_blob/<id>) as `filename` (safe characters only, ends in .pdf), and says
  // what happened in a notice. 'unavailable': this host cannot save files (the caller hides its download buttons).
  async function downloadAsset(url, filename) {
    const href = blobHref(url);
    const ns = await downloads();
    if (!ns) { toast(DL_MSG.unavailable, 'error'); return 'unavailable'; }
    if (!href) { toast(DL_MSG.error, 'error'); return 'error'; }
    if (dlBusy) { toast(DL_MSG.busy); return 'error'; }
    dlBusy = true;
    try {
      let data;
      try {
        const res = await fetch(href);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.blob();
      } catch { toast(DL_MSG.error, 'error'); return 'error'; }
      try {
        await ns.save({ filename: safePdf(filename), data });
        return 'saved';
      } catch (e) {
        const code = e && typeof e.code === 'string' ? e.code : '';
        if (code === 'declined') { toast(DL_MSG.declined); return 'declined'; }
        if (DL_UNAVAILABLE.has(code) || code.startsWith('capability_')) {
          dlNs = null; dlReady = Promise.resolve(null);
          toast(DL_MSG.unavailable, 'error');
          return 'unavailable';
        }
        toast(code === 'rate_limited' ? DL_MSG.busy : DL_MSG.error, 'error');
        return 'error';
      }
    } finally { dlBusy = false; }
  }

  // ---- copy to the clipboard ----
  const COPY_FAILED = 'Copie impossible : sélectionnez le texte.';
  // Writes `text` to the clipboard and returns true. When the browser refuses (or has no clipboard), selects the text
  // of `node` so it can be copied by hand, and returns false: the caller then shows COPY_FAILED.
  async function copyText(text, node) {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('no clipboard');
      await navigator.clipboard.writeText(String(text ?? ''));
      return true;
    } catch {
      if (node) {
        const sel = getSelection(), range = document.createRange();
        range.selectNodeContents(node);
        sel.removeAllRanges(); sel.addRange(range);
      }
      return false;
    }
  }

  // Plain text for a form field: no emphasis marks (** and paired __), no heading # or list marker at the start of a line,
  // trailing spaces removed, several blank lines reduced to one.
  function plainText(s) {
    return String(s ?? '').replace(/\r\n?/g, '\n')
      .replace(/\*\*/g, '').replace(/(?<![\w])__(?=\S)(.+?)(?<=\S)__(?![\w])/g, '$1')
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, '').replace(/^[ \t]*[-*+•][ \t]+/gm, '')
      .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  // ---- loading / empty / unavailable gate ----
  const UNAVAILABLE = ['Données indisponibles pour l\'instant', 'La base de la page ne répond pas. Réessayez dans un moment : vos données ne sont pas perdues.'];
  const INCOMPLETE = 'Synchronisation incomplète — les données seront rétablies à la prochaine session';
  // The notice shown while the stored meta's parts are missing (a sync cut short), with the meta's date if known.
  function incompleteNote(state) {
    const at = state && state.meta && state.meta.generated_at;
    const when = at && !Number.isNaN(Date.parse(at)) ? `Synchronisation du ${fmtStamp(at)} interrompue avant la fin.` : 'La dernière synchronisation s\'est interrompue avant la fin.';
    return emptyBlock(INCOMPLETE, `${when} Vos données ne sont pas perdues : Claude les renverra.`);
  }
  function emptyBlock(title, text) {
    return `<div class="card empty glass"><svg class="empty-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5l3 2"/></svg>
      <p class="empty-title">${esc(title)}</p><p class="empty-text">${esc(text)}</p></div>`;
  }
  // Returns true when the screen should render its content.
  function gate(root, state, empty) {
    let view, html;
    if (!state || state.status === 'loading') {
      view = 'gate-loading';
      html = `<div class="loading" role="status"><span class="sr-only">Chargement des données…</span>${'<div class="card glass skel"></div>'.repeat(3)}</div>`;
    } else if (state.status === 'incomplete' && !state.snapshot) {
      view = 'gate-incomplete';
      html = incompleteNote(state);
    } else if (state.status === 'unavailable' && !state.snapshot) {
      view = 'gate-unavailable';
      html = emptyBlock(...UNAVAILABLE);
    } else if (state.status === 'empty' || !state.snapshot) {
      view = 'gate-empty';
      html = emptyBlock(...empty);
    } else return true;
    if (root.dataset.view !== view || root.dataset.sig !== html) { root.innerHTML = html; root.dataset.view = view; root.dataset.sig = html; }
    return false;
  }

  // Rebuild only when the inputs changed; keeps focus and caret in a rebuilt field with the same id.
  function rebuild(root, view, sig, build) {
    if (root.dataset.view === view && root.dataset.sig === sig) return false;
    const a = document.activeElement;
    const keep = a && root.contains(a) && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
    const first = root.dataset.view !== view;
    build(first);
    root.dataset.view = view;
    root.dataset.sig = sig;
    if (keep) {
      const n = document.getElementById(keep.id);
      if (n) { n.focus(); try { if (keep.s != null) n.setSelectionRange(keep.s, keep.e); } catch { /* not a text field */ } }
    }
    return true;
  }

  const ICON = {
    link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/></svg>',
    doc: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4M9.5 12h6M9.5 15.5h6"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12 20 4l-4 16-4-6.5z"/><path d="M12 13.5 20 4"/></svg>',
    users: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="9" r="3.5"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5M15.5 5.6a3.5 3.5 0 0 1 0 6.8M17.5 14.8c1.8.6 3 2.2 3.5 4.7"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5l3 2"/></svg>',
    target: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".6"/></svg>',
    case: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7" width="17" height="12.5" rx="2.5"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3.5 13h17"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg>',
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/></svg>',
    gap: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7v6M12 16.5v.5"/><circle cx="12" cy="12" r="8.5"/></svg>',
  };

  // Strip leading emoji / pictographs and "Strength:" style prefixes from report bullets.
  const cleanBullet = (s) => String(s ?? '').replace(/^[\s\p{Extended_Pictographic}️‍]+/u, '').replace(/^(strength|gap|point fort|lacune)\s*:\s*/i, '').trim();

  // « annonce de N jours » (red beyond 21 days, only when the age comes from a publication date) or « vue le 2 déc. »
  // (neutral, whatever the age). An unknown, malformed or future date gives no badge. Shared by Offres and the home.
  const AGE_RED_DAYS = 21;
  function ageBadge(app) {
    const p = app && app.posted;
    if (!p || typeof p !== 'object' || !isoDay(p.on)) return '';
    if (p.basis === 'vue') return `<span class="badge age-badge">vue le ${esc(fmtDay(p.on))}</span>`;
    if (p.basis !== 'publiee') return '';
    const n = daysBetween(p.on, today());
    if (!Number.isFinite(n) || n < 0) return '';
    const label = n === 0 ? 'annonce du jour' : `annonce de ${n} ${n === 1 ? 'jour' : 'jours'}`;
    return `<span class="badge age-badge${n > AGE_RED_DAYS ? ' badge-late' : ''}">${label}</span>`;
  }

  // The CV is shown as its page images (/_blob/<asset id>, PNG): the frame refuses PDF links, downloads, <object>,
  // <embed> and window.open, so cv_url (the PDF) is never linked. Only exact /_blob/<id> strings, at most 6 pages.
  const CV_MAX_PAGES = 6;
  const blobPages = (list) => (Array.isArray(list) ? list.map((v) => blobHref(v)).filter(Boolean).slice(0, CV_MAX_PAGES) : []);
  const cvPages = (a) => blobPages(a.cv_pages);

  // ---- the prepared dossier (apps[i].dossier, untrusted): only the expected shapes are kept ----
  const DOSSIER_STATES = { pret: ['Prête', 'badge-good'], a_verifier: ['À vérifier', 'badge-warn'], a_refaire: ['Retouche demandée', 'badge-pending'] };
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const txt = (v) => (typeof v === 'string' ? v.trim() : '');
  const texts = (v) => (Array.isArray(v) ? v.map(txt).filter(Boolean) : []);
  const pairs = (v, k1, k2) => (Array.isArray(v) ? v.filter(isObj).map((x) => [txt(x[k1]), txt(x[k2])]).filter(([x]) => x) : []);
  // An ISO date string (validated_at, a request's created_at), else null.
  const isoStamp = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
  const parisDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' });
  function dossierOf(a) {
    const d = a && a.dossier;
    if (!isObj(d) || !Object.hasOwn(DOSSIER_STATES, d.state)) return null;
    const s = isObj(d.strategy) ? d.strategy : null;
    return {
      state: d.state,
      letter_state: d.letter_state, has_why: d.has_why === true,
      why_draft: typeof d.why_draft === 'string' && d.why_draft.trim() !== '' ? d.why_draft : null,
      retouche_pending: d.retouche_pending === true,
      prepared_at: isoStamp(d.prepared_at),
      validated_at: d.state === 'pret' ? isoStamp(d.validated_at) : null,
      message: txt(d.message),
      check_reasons: d.state === 'a_verifier' ? texts(d.check_reasons) : [],
      strategy: s && {
        titre_cv: txt(s.titre_cv), angle: txt(s.angle), lettre_angle: txt(s.lettre_angle),
        preuves: pairs(s.preuves, 'texte', 'source'), repris: texts(s.mots_cles_repris),
        ecartes: pairs(s.mots_cles_ecartes, 'mot', 'raison'), ecarts: pairs(s.ecarts, 'exigence', 'traitement'),
      },
      answers: Array.isArray(d.answers) ? d.answers.filter(isObj).map((x) => ({ q: txt(x.q), a: txt(x.a), a_short: txt(x.a_short), origin: x.origin === 'annonce' ? 'annonce' : null })).filter((x) => x.q && x.a) : [],
      source_choice: txt(d.source_choice),
      letter_text: typeof d.letter_text === 'string' && d.letter_text.trim() !== '' ? d.letter_text : null,
      letter_url: blobHref(d.letter_url), letter_pages: blobPages(d.letter_pages), letter_stale: d.letter_stale === true,
    };
  }

  // ---- the recruiter contact (apps[i].dossier.contact, untrusted): same host rule as the export (Task 1) ----
  const LINKEDIN_HOSTS = new Set(['www.linkedin.com', 'linkedin.com', 'fr.linkedin.com']);
  function linkedInUrl(u) {
    if (typeof u !== 'string' || /\p{Cc}/u.test(u) || u !== u.trim()) return null;
    let url;
    try { url = new URL(u); } catch { return null; }
    if (url.protocol !== 'https:' || !LINKEDIN_HOSTS.has(url.hostname)) return null;
    return url.port === '' && url.username === '' && url.password === '' ? url : null;
  }
  function isLinkedInProfileUrl(u) { const url = linkedInUrl(u); return url !== null && /^\/in\/[^/]+\/?$/.test(url.pathname); }
  function isLinkedInSearchUrl(u) { const url = linkedInUrl(u); return url !== null && url.pathname === '/search/results/people/' && (url.searchParams.get('keywords') ?? '') !== ''; }
  // The contact of an application, with only what may be shown: links only when they pass the LinkedIn rule (and safeHref).
  function contactOf(a) {
    const c = a && isObj(a.dossier) ? a.dossier.contact : null;
    if (!isObj(c)) return null;
    const s = (v) => (typeof v === 'string' ? v.trim() : '');
    return {
      name: s(c.name), title: s(c.title),
      profile_href: isLinkedInProfileUrl(c.profile_url) ? safeHref(c.profile_url) : null,
      search_href: isLinkedInSearchUrl(c.search_url) ? safeHref(c.search_url) : null,
      source_url: s(c.source_url), found_at: isoStamp(c.found_at), contacted_at: isoStamp(c.contacted_at),
      note: typeof c.note === 'string' ? c.note : '', message: typeof c.message === 'string' ? c.message : '',
    };
  }

  // « Valider pour envoi »: the latest pending valider / devalider request of the row (this page's own included) decides,
  // else the snapshot's validated_at. {on, at}: at is the ISO date of the validation (or of its pending request).
  function validationOf(num, d) {
    const p = globalThis.CapData && CapData.pendingValidation ? CapData.pendingValidation(num) : null;
    if (p) return p.type === 'valider' ? { on: true, at: isoStamp(p.at) } : { on: false, at: null };
    return { on: !!d.validated_at, at: d.validated_at };
  }
  // The status the row will have once the pending requests are applied, else its snapshot status.
  const expectedOf = (a) => (globalThis.CapData && CapData.expectedStatus && CapData.expectedStatus(a.num)) || a.status;
  // The sort (apps[i].tri, the effective verdict: the export already folds in the candidate's choice); null without one.
  const verdictOf = (a) => (a && isObj(a.tri) && typeof a.tri.verdict === 'string' ? a.tri.verdict : null);
  // A kept offer: Evaluated (pending requests counted) with the verdict « garde » or none.
  const isKept = (a, st = expectedOf(a)) => st === 'Evaluated' && (verdictOf(a) === null || verdictOf(a) === 'garde');
  const isValidated = (a) => { const d = dossierOf(a); return !!(d && validationOf(a.num, d).on); };

  const rowParts = { contactOf, dossierOf, validationOf, expectedOf, cvPages, isObj, txt, parisDay, verdictOf, isKept, isValidated };

  // ---- Sent applications, pending requests counted: Speculative to Hired, Rejected, and a Discarded row that was sent
  // (applied_on: an application given up). « Candidatures envoyées » on Aujourd'hui and every row of Candidatures.
  const SUIVI_STATUSES = new Set(['Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected']);
  const inSuivi = (a, st = isObj(a) ? expectedOf(a) : null) => isObj(a) && Number.isInteger(a.num)
    && (SUIVI_STATUSES.has(st) || (st === 'Discarded' && !!isoDay(a.applied_on)));
  // The applications of Candidatures, pending requests counted: { relancer, encours, terminees } (each [{a, st, f?}]),
  // and the figures { envoyees, entretiens, refus, due }. relancer: a follow-up due (snapshot.followups_due) on a row
  // still waiting (Applied to Interview); encours: Speculative to Offer; terminees: Rejected, Hired, a sent Discarded.
  // Aujourd'hui's « candidatures envoyées » and « relances à faire » are envoyees and due.
  const RELANCE_STATUSES = new Set(['Applied', 'Responded', 'Assessment', 'Interview']);
  const ACTIVE_STATUSES = new Set(['Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer']);
  function suivi(snap) {
    const s = isObj(snap) ? snap : {};
    const due = new Map();
    for (const f of Array.isArray(s.followups_due) ? s.followups_due : []) if (isObj(f) && Number.isInteger(f.num)) due.set(f.num, f);
    const m = { relancer: [], encours: [], terminees: [], envoyees: 0, entretiens: 0, refus: 0, due: 0 };
    for (const a of Array.isArray(s.apps) ? s.apps : []) {
      if (!isObj(a) || !Number.isInteger(a.num)) continue;
      const st = expectedOf(a);
      if (!inSuivi(a, st)) continue;
      m.envoyees++;
      if (st === 'Interview') m.entretiens++;
      if (st === 'Rejected') m.refus++;
      if (due.has(a.num) && RELANCE_STATUSES.has(st)) m.relancer.push({ a, st, f: due.get(a.num) });
      else if (ACTIVE_STATUSES.has(st)) m.encours.push({ a, st });
      else m.terminees.push({ a, st });
    }
    m.due = m.relancer.length;
    return m;
  }

  // ---- the state line of a request asked from the page: one rule for the sheet, Offres and Candidatures ----
  const REQ = { ASKED: 'Demandé', SENT: 'Envoyée à Claude', LATER: 'Ce sera fait à la routine de demain matin', BUSY: 'En cours' };
  // apply-requests' refusals that are not already in French, in the page's words; any other reason is shown as written
  const REFUSALS = {
    'dossier not ready': 'dossier pas encore prêt', 'dossier changed since you looked at it': 'dossier modifié depuis',
    'no dossier for this application': 'pas de dossier pour cette offre', 'no contact for this dossier': 'pas de contact pour ce dossier',
    'dossier already prepared': 'dossier déjà prêt', 'only an evaluated offer can be prepared': 'offre déjà traitée',
    'only an evaluated offer can be sorted': 'offre déjà traitée', 'row not found': 'offre introuvable',
    'row not found or status unknown': 'offre introuvable', 'not sent yet': 'candidature pas encore envoyée',
    'invalid url': 'lien invalide', 'already in tracker': 'déjà dans ta liste', 'already requested': 'analyse déjà demandée',
    'already in pipeline': 'déjà en attente d\'analyse', 'not in discard log': 'offre introuvable parmi les écartées',
  };
  const refusal = (reason) => { const w = txt(reason); return (Object.hasOwn(REFUSALS, w) ? REFUSALS[w] : w) || 'raison non précisée'; };
  // requestLine(r, woke, wake): r a request ({state, reason}); woke what CapWake answered for it on this page (true,
  // false), undefined when not known (still waking, or asked before this page load); wake ctx.wake (CapWake.status()).
  //   rejected → « Refusée : raison »; applied → « En cours »; woke → « Envoyée à Claude », not woke → « Ce sera fait à
  //   la routine de demain matin »; not known → « Demandé », or the routine line when the page cannot wake Claude.
  function requestLine(r, woke, wake) {
    if (r && r.state === 'rejected') return `Refusée : ${refusal(r.reason)}`;
    if (r && r.state === 'applied') return REQ.BUSY;
    if (woke === true) return REQ.SENT;
    if (woke === false) return REQ.LATER;
    return typeof wake === 'string' && wake !== 'available' ? REQ.LATER : REQ.ASKED;
  }

  const statusChip = (s) => `<span class="status s-${tone(s)}">${esc(statusLabel(s))}</span>`;

  // ---- status proposals (snapshot.proposals, untrusted): Aujourd'hui « À confirmer » and the Candidatures cards ----
  const PROPOSAL_ID = /^p-[0-9a-f]{16}$/;
  const settledProposals = new Set(); // confirmed or ignored on this page, hidden before the handled/ listener delivers
  // The well-formed proposals not handled yet, whose target is not already the expected status (unknown row: none).
  function openProposals(snap) {
    const handled = globalThis.CapData ? CapData.handledIds() : new Set();
    const seen = new Set();
    return (snap && Array.isArray(snap.proposals) ? snap.proposals : []).filter((p) => {
      if (!isObj(p) || typeof p.id !== 'string' || !PROPOSAL_ID.test(p.id) || seen.has(p.id)) return false;
      if (!Number.isInteger(p.ref) || p.ref < 1 || !STATUSES.includes(p.to_status) || !isObj(p.evidence)) return false;
      seen.add(p.id);
      if (handled.has(p.id) || settledProposals.has(p.id)) return false;
      const st = (globalThis.CapData && CapData.expectedStatus(p.ref)) || null;
      return st != null && st !== p.to_status;
    });
  }
  // One proposal row: [company], the move (from → to), the e-mail it comes from, « Confirmer » and « Ignorer ».
  // `app` is its row of the snapshot (or undefined). The Candidatures card leaves the company out (its title says it) and the
  // ids (Aujourd'hui's rows keep theirs: the same proposal may be on both screens).
  function proposalHtml(p, app, { company = true, ids = true } = {}) {
    const name = app && (txt(p.company) === '?' || !txt(p.company)) ? companyLabel(app) : txt(p.company) || 'Entreprise non précisée';
    const from = STATUSES.includes(p.from_status) ? p.from_status : app && app.status;
    const ev = p.evidence;
    const date = isoDay(ev.date) ? fmtDay(ev.date) : fmtStamp(ev.date);
    const meta = [txt(ev.from), date === '—' ? '' : date].filter(Boolean).map(esc).join(' · ');
    const move = `<span class="prop-move">${from ? statusChip(from) : ''}<span class="prop-arrow">→</span>${statusChip(p.to_status)}</span>`;
    return `<li class="prop" data-proposal="${esc(p.id)}">
        <p class="prop-head">${company ? `<strong class="prop-co">${esc(name)}</strong>` : '<span class="prop-co">Statut proposé</span>'}${move}</p>
        <div class="prop-proof">${meta ? `<p class="prop-meta">${meta}</p>` : ''}${txt(ev.subject) ? `<p class="prop-subj">${esc(txt(ev.subject))}</p>` : ''}${txt(ev.excerpt) ? `<p class="prop-excerpt">${esc(txt(ev.excerpt))}</p>` : ''}</div>
        <div class="req-row prop-actions"><button type="button" class="btn btn-acc"${ids ? ` id="confirm-${esc(p.id)}"` : ''} data-confirm>Confirmer</button>
          <button type="button" class="btn btn-soft"${ids ? ` id="ignore-${esc(p.id)}"` : ''} data-ignore>Ignorer</button></div>
        <p class="req-err" role="alert" hidden></p></li>`;
  }
  // « Confirmer »: a status request, Claude woken on it (CapWake.after, anchored on the button), then the proposal is
  // marked handled. « Ignorer »: only marked handled. Resolves true once the proposal is done (the caller removes its
  // row), false when nothing was written (the row stays, its buttons enabled again, with the reason) or a click is
  // already in flight. Claude not woken: a notice says the routine will do it. The row waits for the wake (it anchors
  // the comment) at most WAKE_WAIT_MS, then the wake goes on without it.
  const LATER = 'Ce sera fait à la routine de demain matin.';
  const WAKE_WAIT_MS = 4000;
  const sayIfLater = (r) => { if (r && r.id && !r.woke) toast(LATER); };
  async function settleProposal(li, p, confirm) {
    if (!p || li.dataset.busy) return false;
    li.dataset.busy = '1';
    const buttons = li.querySelectorAll('button');
    const err = li.querySelector('.req-err');
    buttons.forEach((b) => { b.disabled = true; });
    if (err) err.hidden = true;
    try {
      if (confirm) {
        const req = CapData.requestStatus(p.ref, p.to_status);
        const wake = globalThis.CapWake ? CapWake.after(req, li.querySelector('[data-confirm]') || li) : null;
        await req;
        settledProposals.add(p.id); // the request is written: the proposal is done even if marking it fails below
        if (wake) {
          let timer;
          const first = await Promise.race([wake, new Promise((r) => { timer = setTimeout(() => r(null), WAKE_WAIT_MS); })]);
          clearTimeout(timer);
          if (first) sayIfLater(first); else wake.then(sayIfLater);
        }
      }
      await CapData.markHandled(p.id);
      settledProposals.add(p.id);
    } catch (e) {
      if (!settledProposals.has(p.id)) {
        delete li.dataset.busy;
        buttons.forEach((b) => { b.disabled = false; });
        if (err) { err.textContent = (e && e.message) || 'La demande n\'a pas pu être enregistrée.'; err.hidden = false; }
        return false;
      }
    }
    return true;
  }
  const proposals = { open: openProposals, html: proposalHtml, settle: settleProposal };

  // ---- Outlook interviews (CapOutlook state): the events from `today` to `days` days later, soonest first, as
  // {e, t (start ms), day}. Aujourd'hui « Entretiens à venir » and the Candidatures cards; [] while the calendar is not readable.
  function eventStart(e) {
    if (e && Number.isFinite(e.startMs)) return e.startMs; // CapOutlook resolves the {dateTime, timeZone} pair
    const t = Date.parse(e && e.start && typeof e.start.dateTime === 'string' ? e.start.dateTime : '');
    return Number.isNaN(t) ? null : t;
  }
  function upcomingEvents(o, from, days) {
    const cal = o && (o.calendar || o);
    if (!cal || cal.status !== 'ok' || !Array.isArray(o.events)) return [];
    const last = addDays(from, days);
    return o.events.map((e) => ({ e, t: eventStart(e) }))
      .filter((x) => isObj(x.e) && x.t !== null)
      .map((x) => ({ ...x, day: isoDay(x.e.day) || parisDay.format(new Date(x.t)) }))
      .filter((x) => x.day >= from && x.day <= last)
      .sort((a, b) => a.t - b.t);
  }

  // ---- the native rows: company tile, row, group, pill, segmented control, chips. Each returns markup; every text
  // goes through esc(), every link through the rules below. Screens delegate clicks on the data-* attributes. ----

  // Tile colours: white initials on each keep at least 4.5:1.
  const LOGO_COLORS = ['#1F6F8B', '#5E35B1', '#0B6E4F', '#C2185B', '#3949AB', '#00796B', '#455A64', '#B23C00', '#6D4C41', '#2D2D33'];
  const LOGO_SKIP = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'et', 'en', 'the', 'of', 'and']);
  // FNV-1a over the folded name: the same company gets the same colour on every load, whatever its case or spacing.
  function hash32(s) {
    let h = 0x811c9dc5;
    for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
    return h;
  }
  // logo(name) -> { initials, bg }. initials: two characters, upper case (« Acme Corp » → AC, « Société Générale » → SG,
  // « HelloWork » → HW, « Delta » → DE), « ? » when the name has no letter or digit; bg: one of LOGO_COLORS.
  function logo(name) {
    const key = fold(name).replace(/\s+/g, ' ').trim();
    const words = (String(name ?? '').match(/[\p{L}\p{N}]+/gu) || []);
    const kept = words.filter((w) => !LOGO_SKIP.has(fold(w)));
    const w = kept.length >= 2 ? kept : words;
    let initials = '?';
    if (w.length >= 2) initials = [...w[0]][0] + [...w[1]][0];
    else if (w.length === 1) {
      const c = [...w[0]];
      const camel = c.findIndex((x, i) => i > 0 && /\p{Lu}/u.test(x) && /\p{Ll}/u.test(c[i - 1]));
      initials = c[0] + (camel > 0 ? c[camel] : c[1] || '');
    }
    return { initials: initials.toUpperCase(), bg: LOGO_COLORS[hash32(key) % LOGO_COLORS.length] };
  }

  // pillHtml(text, tone) -> '<span class="pill pill-{tone}">text</span>'. tone: 'good' (a 4/5 score, good news),
  // 'warn' (waits for an action), 'acc' (the accent), 'neutral' (the rest; also any unknown tone).
  const PILL_TONES = new Set(['good', 'warn', 'neutral', 'acc']);
  const pillHtml = (text, tone) => `<span class="pill pill-${PILL_TONES.has(tone) ? tone : 'neutral'}">${esc(text)}</span>`;

  // Extra attributes a row may carry: id, title, role, aria-* and data-* only (no event handler, no href, no style).
  const ATTR_NAME = /^(?:id|title|role|aria-[a-z]+|data-[a-z0-9-]+)$/;
  const attrsHtml = (attrs) => Object.entries(attrs && typeof attrs === 'object' ? attrs : {})
    .filter(([k, v]) => ATTR_NAME.test(k) && v != null && v !== false)
    .map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const ROW_CHEV = '<svg class="row-chev" viewBox="0 0 8 14" aria-hidden="true"><path d="M1 1l6 6-6 6"/></svg>';
  // rowHtml({ logo, title, sub, pill, href, attrs }) -> '<li>…</li>', one row of a group (groupHtml).
  //   logo:  a company name (string, its tile through logo()) or { initials, bg: '#rrggbb' }; absent: no tile.
  //   title: the first line, plain text; sub: the grey second line, plain text, optional. Both cut with an ellipsis.
  //   pill:  markup from pillHtml(), shown at the right; absent: a chevron instead.
  //   href:  '#route' (same page) or an https:// link (new tab) → the row is an <a>; anything else is dropped.
  //          Without href the row is a <button type="button">: give it attrs such as { 'data-open': num }.
  //   attrs: extra attributes of the <a> / <button> (id, title, role, aria-*, data-*), values escaped.
  function rowHtml({ logo: l, title, sub, pill, href, attrs } = {}) {
    let tile = '';
    if (typeof l === 'string') l = logo(l);
    if (l && typeof l === 'object') {
      const bg = typeof l.bg === 'string' && /^#[0-9a-f]{6}$/i.test(l.bg) ? l.bg : logo(l.initials).bg;
      tile = `<span class="logo" style="--logo:${bg}" aria-hidden="true">${esc([...String(l.initials ?? '')].slice(0, 2).join(''))}</span>`;
    }
    const text = `<span class="row-text"><span class="row-title">${esc(title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ''}</span>`;
    const inner = `${tile}${text}${pill || ROW_CHEV}`;
    const local = typeof href === 'string' && /^#[A-Za-z0-9_-]*$/.test(href) ? href : null;
    const ext = local ? null : safeHref(href);
    if (local) return `<li><a class="row" href="${esc(local)}"${attrsHtml(attrs)}>${inner}</a></li>`;
    if (ext) return `<li><a class="row" href="${esc(ext)}" target="_blank" rel="noopener noreferrer"${attrsHtml(attrs)}>${inner}</a></li>`;
    return `<li><button type="button" class="row"${attrsHtml(attrs)}>${inner}</button></li>`;
  }
  // groupHtml(title, rowsHtml) -> a white rounded group of rows under its grey title (plain text, optional);
  // '' when rowsHtml is empty: an empty group is never shown.
  function groupHtml(title, rowsHtml) {
    if (!rowsHtml) return '';
    return `<section class="group">${title ? `<h2 class="group-title">${esc(title)}</h2>` : ''}<ul class="group-list">${rowsHtml}</ul></section>`;
  }
  // segHtml(name, items: [{ id, label, count? }], current, label?) -> a segmented control: one <button> per item with
  // data-seg="{name}" data-id="{id}" and aria-pressed (true for current); count shown after the label when given;
  // label is the group's aria-label.
  function segHtml(name, items, current, label) {
    const b = (it) => `<button type="button" data-seg="${esc(name)}" data-id="${esc(it.id)}" aria-pressed="${it.id === current}">${esc(it.label)}${it.count != null ? ` <span class="seg-n">${esc(fmtNum(it.count))}</span>` : ''}</button>`;
    return `<div class="seg" role="group"${label ? ` aria-label="${esc(label)}"` : ''}>${(items || []).map(b).join('')}</div>`;
  }
  // chipsHtml(name, items: [{ id, label, count? }], current, label?) -> a row of chips, same shape as segHtml: one
  // <button class="fchip"> per item with data-chips="{name}" data-id="{id}" and aria-pressed; scrolls sideways.
  function chipsHtml(name, items, current, label) {
    const b = (it) => `<button type="button" class="fchip" data-chips="${esc(name)}" data-id="${esc(it.id)}" aria-pressed="${it.id === current}">${esc(it.label)}${it.count != null ? `<span class="fchip-n">${esc(fmtNum(it.count))}</span>` : ''}</button>`;
    return `<div class="chips scroll" role="group"${label ? ` aria-label="${esc(label)}"` : ''}>${(items || []).map(b).join('')}</div>`;
  }

  // cross-screen requests: { openApp: 3 } (app.js opens that application's sheet over the current tab, once the
  // snapshot holds it)
  const intent = {};

  globalThis.CapUI = {
    logo, rowHtml, groupHtml, pillHtml, segHtml, chipsHtml,
    esc, safeHref, blobHref, hostOf, fold, companyLabel, toast, dialog, closeDialog, trapTab, gate, rebuild, reduced, emptyBlock, incompleteNote, INCOMPLETE,
    STATUSES, statusLabel, statusChip, tone, SENT, CLOSED, inSuivi, suivi, proposals, upcomingEvents, REQ, REFUSALS, refusal, requestLine,
    today, parisHour, isoDay, addDays, daysBetween, fmtDay, fmtLong, fmtStamp, fmtNum, plural,
    ICON, cleanBullet, ageBadge, rowParts, intent, downloads, canDownload, downloadAsset, pdfName, copyText, COPY_FAILED, plainText, isLinkedInProfileUrl, isLinkedInSearchUrl,
  };
})();
