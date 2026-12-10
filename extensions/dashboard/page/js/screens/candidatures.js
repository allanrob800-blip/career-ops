/* Cap — Candidatures: a stub until Task 11 of the refonte fills it. The data gate (loading, empty, unavailable), then an
 * empty body. Classic script. */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucune candidature pour l\'instant', 'Les candidatures envoyées apparaîtront ici.'];
  function render(root, state) {
    if (!CapUI.gate(root, state, EMPTY)) return;
    CapUI.rebuild(root, 'candidatures', '', () => { root.innerHTML = ''; });
  }
  Screens.candidatures = { render };
})();
