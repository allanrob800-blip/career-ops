/* Cap — Documents: a stub until Task 12 of the refonte fills it. The data gate (loading, empty, unavailable), then an
 * empty body. Classic script. */
(() => {
  'use strict';
  const Screens = (globalThis.Screens = globalThis.Screens || {});
  const EMPTY = ['Aucun document pour l\'instant', 'Les CV et les lettres préparés apparaîtront ici.'];
  function render(root, state) {
    if (!CapUI.gate(root, state, EMPTY)) return;
    CapUI.rebuild(root, 'documents', '', () => { root.innerHTML = ''; });
  }
  Screens.documents = { render };
})();
