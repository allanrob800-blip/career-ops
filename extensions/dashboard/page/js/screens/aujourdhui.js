/* Cap — Aujourd'hui: a stub until Task 8 of the refonte fills it. The data gate (loading, empty, unavailable), then an
 * empty body. Classic script. */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Rien à afficher pour l\'instant', 'Les offres et les candidatures apparaîtront ici après la prochaine synchronisation.'];
  function render(root, state) {
    if (!CapUI.gate(root, state, EMPTY)) return;
    CapUI.rebuild(root, 'aujourdhui', '', () => { root.innerHTML = ''; });
  }
  Screens.aujourdhui = { render };
})();
