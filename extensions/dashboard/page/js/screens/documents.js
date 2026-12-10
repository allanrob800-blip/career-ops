/*
 * Documents: every CV and letter prepared, in one place. Top to bottom:
 *   1. segments « CV » and « Lettres », each with its count: the applications with a CV page image (`cv_pages`), the
 *      dossiers with a letter page image (`dossier.letter_pages`). An application with no image is not shown;
 *   2. a grid of first pages (2 columns on a phone, 4 to 6 from 900px), newest first (`dossier.prepared_at`, otherwise
 *      the application's `date`). Each card: the first page, the company and a state: « Prêt, à relire », « À revoir »
 *      (a dossier to check or being redone), « Validé », « Envoyé le … » (`applied_on`). An offer given up before it
 *      was sent (Discarded, no `applied_on`) is not shown, as in Candidatures;
 *   3. a tap opens the viewer (CapFiche.viewer): the pages, « Télécharger » where the host saves files, « Ouvrir l'offre »
 *      (CapApp.openApp).
 * Every value of the snapshot is untrusted: images are only /_blob/ URLs (CapUI.rowParts), text goes through esc().
 * Classic script.
 */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucun document pour l\'instant', 'Les CV et les lettres préparés apparaîtront ici.'];
  const NONE = { cv: 'Aucun CV pour l\'instant.', letter: 'Aucune lettre pour l\'instant.' };
  const KINDS = [{ id: 'cv', label: 'CV', one: 'CV' }, { id: 'letter', label: 'Lettres', one: 'Lettre' }];
  const { esc } = CapUI;
  const { isObj, dossierOf, cvPages, validationOf, expectedOf } = CapUI.rowParts;
  const ui = { kind: 'cv' };
  let lastState = null;

  const pagesOf = (a, kind) => (kind === 'cv' ? cvPages(a) : (dossierOf(a) ? dossierOf(a).letter_pages : []));
  // The time a document was made: the dossier's preparation, else the application's date; 0 when neither is a date.
  function stamp(a) {
    const d = dossierOf(a);
    for (const v of [d && d.prepared_at, a.date]) { const t = typeof v === 'string' ? Date.parse(v) : NaN; if (!Number.isNaN(t)) return t; }
    return 0;
  }
  function stateOf(a) {
    if (CapUI.isoDay(a.applied_on)) return `Envoyé le ${CapUI.fmtDay(a.applied_on)}`;
    const d = dossierOf(a);
    if (d && (d.state === 'a_verifier' || d.state === 'a_refaire')) return 'À revoir';
    return d && validationOf(a.num, d).on ? 'Validé' : 'Prêt, à relire';
  }
  // An offer given up before it was sent (pending requests counted): its documents are not shown.
  const givenUp = (a) => expectedOf(a) === 'Discarded' && !CapUI.isoDay(a.applied_on);
  // { cv: [app…], letter: [app…] }, each newest first.
  function model(state) {
    const m = { cv: [], letter: [] };
    for (const a of Array.isArray(state.snapshot && state.snapshot.apps) ? state.snapshot.apps : []) {
      if (!isObj(a) || !Number.isInteger(a.num) || givenUp(a)) continue;
      for (const k of KINDS) if (pagesOf(a, k.id).length) m[k.id].push(a);
    }
    for (const k of KINDS) m[k.id].sort((x, y) => stamp(y) - stamp(x) || y.num - x.num);
    return m;
  }

  function cardHtml(a, kind) {
    const co = CapUI.companyLabel(a);
    const st = stateOf(a);
    const one = KINDS.find((k) => k.id === kind).one;
    return `<li><button type="button" class="doc-card" data-num="${a.num}" data-kind="${kind}" aria-label="${esc(`${one} ${co}, ${st}`)}">`
      + `<span class="doc-page"><img src="${esc(pagesOf(a, kind)[0])}" alt="" width="1240" height="1754" loading="lazy" decoding="async"></span>`
      + `<span class="doc-co">${esc(co)}</span><span class="doc-st${st === 'Validé' || st.startsWith('Envoyé') ? ' is-done' : ''}">${esc(st)}</span></button></li>`;
  }

  function render(root, state) {
    lastState = state;
    if (!CapUI.gate(root, state, EMPTY)) return;
    const m = model(state);
    if (!m.cv.length && !m.letter.length) {
      CapUI.rebuild(root, 'documents', 'empty', () => { root.innerHTML = CapUI.emptyBlock(...EMPTY); });
      bind(root);
      return;
    }
    if (!m[ui.kind].length && m[ui.kind === 'cv' ? 'letter' : 'cv'].length && !root.dataset.touched) ui.kind = ui.kind === 'cv' ? 'letter' : 'cv';
    const kind = ui.kind;
    const list = m[kind];
    const items = KINDS.map((k) => ({ id: k.id, label: k.label, count: m[k.id].length }));
    const sig = JSON.stringify([kind, list.map((a) => [a.num, a.company, pagesOf(a, kind)[0], stateOf(a)])]);
    CapUI.rebuild(root, 'documents', sig, () => {
      // the segment ids are the kinds: « CV » → cv, « Lettres » → lettres in the markup
      const seg = CapUI.segHtml('doc', items.map((i) => ({ ...i, id: i.id === 'letter' ? 'lettres' : i.id })), kind === 'letter' ? 'lettres' : 'cv', 'Type de document');
      root.innerHTML = `${seg}${list.length ? `<ul class="docs-grid">${list.map((a) => cardHtml(a, kind)).join('')}</ul>` : `<p class="empty-text docs-none">${esc(NONE[kind])}</p>`}`;
    });
    bind(root);
  }

  function bind(root) {
    if (root.__capDocs) return;
    root.__capDocs = true;
    root.addEventListener('click', (e) => {
      const s = e.target.closest('button[data-seg=doc]');
      if (s) {
        ui.kind = s.dataset.id === 'lettres' ? 'letter' : 'cv';
        root.dataset.touched = '1';
        if (lastState) render(root, lastState);
        const again = root.querySelector('button[data-seg=doc][aria-pressed=true]');
        if (again) again.focus();
        return;
      }
      const c = e.target.closest('.doc-card');
      if (!c || !lastState || !globalThis.CapFiche) return;
      const num = Number(c.dataset.num);
      const a = (lastState.snapshot && Array.isArray(lastState.snapshot.apps) ? lastState.snapshot.apps : []).find((x) => isObj(x) && x.num === num);
      if (a) CapFiche.viewer(c.dataset.kind === 'letter' ? 'letter' : 'cv', a, { offer: true });
    });
  }

  Screens.documents = { render };
})();
