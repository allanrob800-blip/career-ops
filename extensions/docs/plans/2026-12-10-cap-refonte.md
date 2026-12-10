# Cap, refonte : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refaire la page Cap en style natif (quatre onglets, fiche allégée, bilan, bandeau de souci, documents) et rendre « Préparer », « Analyser un lien » et les autres gestes immédiats grâce au réveil d'une session Claude dédiée.

**Architecture:**
- **Données.** L'instantané (`extensions/dashboard/lib/snapshot.mjs`) gagne un bilan chiffré et la mobilité du kit. `apply-requests.mjs` gagne deux types de demande, `analyser` et `kit`.
- **Session Cap.** Un nouveau script, `extensions/agents/cap-session.mjs`, porte le verrou partagé et le quota du jour. Les consignes de la session vivent dans `extensions/agents/cap-session.md`.
- **Page.** La page (`extensions/dashboard/page/`) est réécrite écran par écran sur les mêmes globales (`CapData`, `CapUI`, `Screens`, `CapFiche`, `CapApp`). Un module `CapWake` appelle `comments.sendToClaude` après chaque demande écrite.

**Tech Stack:**
- Node.js `.mjs`, `node:test`.
- Page en JS classique (IIFE) et CSS, testée avec Playwright et Chromium (`extensions/dashboard/test/page/harness.mjs`).
- API d'artefact claude.ai : `db`, `mcp`, `downloads`, `assets`, et le nouveau `comments`.

**Spec:** `extensions/docs/specs/2026-12-10-cap-refonte-design.md`. Lire aussi `/tmp/claude-0/-home-user/5f9886da-a067-5c75-83fb-44907f0cc556/scratchpad/cap-code-survey.md`, le relevé du code actuel (noms, lignes, champs) ; s'il manque, le code fait foi.

**Lancer les tests :**
- `node --test 'extensions/dashboard/test/**/*.test.mjs'`
- `node --test 'extensions/agents/test/**/*.test.mjs'`

Les tests de page ont besoin de Chromium : `harness.mjs` utilise `/opt/pw-browsers/chromium`.

## Global Constraints

- Approche A : ne modifier que `extensions/**` et `.claude/agents/**`. Rien dans `modes/`, `AGENTS.md`, les scripts racine ou `templates/`.
- Dépôt public : aucune donnée du candidat (noms d'employeurs réels, chiffres réels, plancher de salaire) dans le code, les tests, les fixtures ou les commits. Fixtures fictives seulement.
- Texte de l'interface en français, phrases courtes, sans emoji, sans texte qui explique ce que fait l'outil, sans « rédigé par Claude ».
- La page n'affiche ni le nom, ni l'e-mail, ni le téléphone, ni le lien LinkedIn du candidat.
- Style :
  - police `Figtree` (lien Google Fonts `css2` dans `index.html`), repli `system-ui, -apple-system, sans-serif` ;
  - accent unique `#0A66FF` ;
  - vert `#1E8E3E` sur `#E3F5E8` pour une note de 4/5 ou plus et les bonnes nouvelles ;
  - orange `#A45A00` sur `#FFF4E5` pour ce qui attend une action ;
  - gris `#6C6C73` sur `#F2F2F7` pour le reste ;
  - fond `#F2F2F7`, groupes blancs aux coins de 14 px, séparateurs `#E5E5EA`.

  Le mode sombre garde ces rôles avec des teintes sombres (`light-dark()`).
- Mobile d'abord (390 px), ordinateur à partir de 900 px :
  - barre latérale à la place de la barre d'onglets flottante ;
  - Offres et Candidatures en deux colonnes, la liste et la fiche ;
  - Aujourd'hui en deux colonnes.
- Accessibilité :
  - cibles tactiles d'au moins 44 px ;
  - contraste 4,5:1 ;
  - vrais `<button>` et `<a href>` ;
  - `prefers-reduced-motion` et `data-motion=reduce` respectés.
- Aucune valeur de la page (lien, texte collé, retouche) n'entre dans une commande shell : passage par fichier ou par tableau d'arguments de `spawn` sans shell.
- Une valeur de formulaire jamais confirmée s'affiche comme case à remplir, jamais devinée.
- Commits terminés par les deux lignes de signature de la session (le contrôleur les donne).

## Review Focus

1. **Réveil indisponible ou refusé** (`canSendToClaude` ≠ `available`, accord refusé, `claude_unavailable`) : la demande est écrite une seule fois, et la page dit « Ce sera fait à la routine de demain matin ». Test : Task 7, `wake falls back without a second request`.
2. **Double appui sur « Préparer le dossier » ou « Analyser »** : une seule demande et un seul réveil. Test : Task 7, `double tap writes one request and one wake`.
3. **Lien collé invalide ou déjà connu** (non https, déjà au tracker, déjà en attente) : refus lisible, sans plantage. Tests : Task 2, `analyser refuses non-https and known urls` ; Task 9, `paste field rejects http link before writing`.
4. **Noms longs sur iPhone** (entreprise ou poste de 80 caractères) : ni débordement ni ligne cassée, avec des points de suspension. Test : Task 6, `long names ellipsize at 390px`.
5. **Instantané ancien, sans `bilan` ni `kit.mobility`** : « Cette semaine » est masqué, la ligne Mobilité est une case à remplir, et la page ne plante pas. Test : Task 8, `today without bilan hides the week block`.

---

### Task 1: Bilan chiffré et mobilité dans l'instantané

**Files:**
- Modify: `extensions/dashboard/lib/snapshot.mjs` (`buildKit` vers la ligne 262, `buildSnapshot` vers la ligne 363)
- Modify: `extensions/dashboard/lib/chunk.mjs` (ajouter `'bilan'` à `META_KEYS`)
- Modify: `extensions/dashboard/export.mjs` (`collectInput` : lire `data/form-kit.json`)
- Create: `extensions/dashboard/lib/bilan.mjs`
- Test: `extensions/dashboard/test/bilan.test.mjs`, `extensions/dashboard/test/snapshot.test.mjs`

**Interfaces:**
- Produces:
  - `computeBilan({scanHistoryContent, trackerContent, routineAt, now}) -> {semaine:{vues, gardees, evaluees, retenues}, dernier_passage:{at, vues, gardees, evaluees, retenues}|null}`.
  - `snapshot.bilan`, une clé de méta.
  - `kit` gagne l'entrée `{key:'mobility', label:'Mobilité', value}` quand une valeur existe.
  - `buildSnapshot(input)` accepte `input.formKitJson` (texte brut de `data/form-kit.json`, ou `null`).
- Rules:
  - « Semaine » = les 7 jours de Paris qui finissent au jour de `now`, inclus.
  - `vues` = les lignes de `scan-history.tsv` (colonne `first_seen`, AAAA-MM-JJ) dans la période ; `gardees` = celles de statut `added`.
  - `evaluees` = les lignes du tracker datées dans la période ; `retenues` = celles dont la note est d'au moins 4,0.
  - `dernier_passage` compte de la même façon sur le seul jour de Paris de `routineAt` ; il vaut `null` sans `routineAt`.
  - `data/form-kit.json` = `{"schema":1,"values":{"notice"?,"salary_sentence"?,"mobility"?}}`. Ses valeurs remplacent celles de `form_kit` dans `profile.yml` pour les clés `notice`, `salary_sentence` et `mobility`. Fichier absent ou illisible : il est ignoré.

- [ ] **Step 1: Write the failing tests**

```js
test('bilan counts the 7 Paris days ending today', () => {
  const scan = 'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n' +
    'https://a.example/1\t2026-11-21\tp\tt\tc\tadded\n' +   // dehors
    'https://a.example/2\t2026-11-22\tp\tt\tc\tadded\n' +   // dedans
    'https://a.example/3\t2026-11-27\tp\tt\tc\tskipped_title\n';
  const tracker = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n' +
    '| 1 | 2026-11-27 | Acme | PM | 4.2/5 | Evaluated | ❌ | [001](r) | |\n| 2 | 2026-11-20 | Beta | AE | 4.5/5 | Evaluated | ❌ | [002](r) | |\n';
  const b = computeBilan({ scanHistoryContent: scan, trackerContent: tracker, routineAt: '2026-11-27T06:40:00Z', now: new Date('2026-11-27T10:00:00+01:00') });
  assert.deepEqual(b.semaine, { vues: 2, gardees: 1, evaluees: 1, retenues: 1 });
  assert.deepEqual(b.dernier_passage, { at: '2026-11-27T06:40:00Z', vues: 1, gardees: 0, evaluees: 1, retenues: 1 });
});
test('bilan without routine has no dernier_passage', () => { /* routineAt null -> dernier_passage === null */ });
test('snapshot meta carries bilan and kit mobility from form-kit.json', () => { /* buildSnapshot with formKitJson '{"schema":1,"values":{"mobility":"Prêt à déménager"}}' -> snapshot.bilan is an object, kit has key mobility */ });
test('unreadable form-kit.json is ignored', () => { /* formKitJson '{' -> no throw, no mobility key */ });
```

- [ ] **Step 2: Run the tests and check that they fail**

Run: `node --test extensions/dashboard/test/bilan.test.mjs extensions/dashboard/test/snapshot.test.mjs`
Expected: FAIL (`computeBilan` is not defined).

- [ ] **Step 3: Implement**
  - `computeBilan` in `lib/bilan.mjs`. Paris days with `Intl.DateTimeFormat('fr-CA', {timeZone:'Europe/Paris'})`, as in `parisDay` elsewhere. Read the tracker with the existing parser (`parseTracker` / `tracker-parse.mjs`).
  - Wire `computeBilan` into `buildSnapshot`, with `bilan` in `META_KEYS`.
  - Read `formKitJson` in `buildKit`, and add `formKitJson` to `collectInput` in `export.mjs`.
  - Check that `metaFits` still holds on the fixtures.

- [ ] **Step 4: Run the tests, including the old ones**

Run: `node --test 'extensions/dashboard/test/*.test.mjs'`
Expected: PASS.

- [ ] **Step 5: Commit**

### Task 2: Requests `analyser` and `kit`

**Files:**
- Modify: `extensions/dashboard/apply-requests.mjs` (`validate` vers la ligne 74, sessions, application)
- Create: `extensions/agents/lib/cap-analyses.mjs`
- Test: `extensions/dashboard/test/apply-requests.test.mjs`, `extensions/agents/test/cap-analyses.test.mjs`

**Interfaces:**
- Produces:
  - Request `{type:'analyser', url, text?, created_at, state:'pending'}`:
    - `url` is required: https, 500 characters at most, no control character, space or `|` (same rules as `remettre_url`);
    - `text` is optional: 1 to 20000 characters, control characters other than newline and tab refused.
  - Request `{type:'kit', key, value}`:
    - `key` is one of `'notice'|'salary_sentence'|'mobility'`;
    - `value` is 1 to 300 characters on one line.
  - `data/cap-analyses.json` = `{schema:1, items:{"<request id>":{url, text:string|null, requested_at, state:'en_attente'|'en_cours'|'faite'|'texte_requis'|'refusee', num:number|null, raison:string|null}}}`.
  - `lib/cap-analyses.mjs`:
    - `readCapAnalyses(root) -> {schema, items}`, returning an empty registry when the file is absent and throwing when it is unreadable;
    - `writeCapAnalyses(root, doc)` (atomic write);
    - `setAnalyseState(doc, id, {state, num?, raison?})`.
  - `kit` writes `data/form-kit.json` (`{schema:1, values:{...}}`, atomic write), the newest `created_at` winning per key.
- Refusals for `analyser`, word for word:
  - `already in tracker`: the URL's `keyOf` matches a tracker row or a report URL;
  - `already requested`: an item for the same URL is `en_attente` or `en_cours`;
  - `invalid url`.
- A `texte_requis` item that receives a new `analyser` for the same URL with a `text` goes back to `en_attente` with that text.

- [ ] **Step 1: Write the failing tests**
  - `analyser writes cap-analyses en_attente`
  - `analyser refuses non-https and known urls` (`http://…` gives `invalid url` ; a fixture URL already in the tracker gives `already in tracker`)
  - `analyser with text revives texte_requis`
  - `kit writes form-kit.json newest wins`
  - `kit refuses unknown key`

  Each test checks the `results[].state` and `reason` values and the written file.

- [ ] **Step 2: Run them and check that they fail**

Run: `node --test extensions/dashboard/test/apply-requests.test.mjs extensions/agents/test/cap-analyses.test.mjs`

- [ ] **Step 3: Implement**
  - One session class per file, following `capSession` and `pipelineSession`: one write at the end of the run, and the `applied` results switch to `rejected` if the write fails.
  - Expose the registry in the snapshot: `snapshot.analyses = [{id, url, state, num, raison, requested_at}]`, the last 30 days. Add `analyses` to `ARRAYS` in `chunk.mjs` and to `assemble()` in `page/js/data.js`.

- [ ] **Step 4: Run all the dashboard and agents tests**

Expected: PASS.

- [ ] **Step 5: Commit**

### Task 3: Shared lock and quota (`cap-session.mjs`)

**Files:**
- Create: `extensions/agents/cap-session.mjs`
- Test: `extensions/agents/test/cap-session.test.mjs`

**Interfaces:**
- Produces the CLI, with `data_root` from `path-resolver.mjs`:
  - `node extensions/agents/cap-session.mjs lock --who routine|session [--now ISO]`
    - exit 0: lock taken, and stdout `{"ok":true,"who":…,"since":…}`;
    - exit 3: held by the other one, and stdout `{"ok":false,"held_by":…,"since":…}`.
  - `… unlock --who routine|session`: exit 0, and a no-op if the other one holds it.
  - `… status [--now ISO]` → `{"held_by":null|…,"since":…,"expired":bool}`.
  - `… quota-take [--now ISO]`: exit 0 and `{"ok":true,"used":n,"max":6}`, or exit 3 and `{"ok":false,"used":6,"max":6}`.
  - `… quota-status [--now ISO]`.
- Files:
  - `data/cap-lock.json` = `{schema:1, held_by, since}`;
  - `data/cap-session.json` = `{schema:1, day:'AAAA-MM-JJ', long_jobs:n}`.
  - Both are written atomically.
- Rules:
  - The lock expires 120 minutes after `since`; an expired lock can be taken.
  - The quota is 6 per Paris day, and resets when the day changes.
  - The script never runs git: the caller commits and pushes, as described in `cap-session.md`.

- [ ] **Step 1: Write the failing tests**
  - `lock taken then refused to the other`
  - `lock expires after 120 min`
  - `same holder relocks`
  - `unlock by other is a no-op`
  - `quota allows 6 then refuses`
  - `quota resets next Paris day` (`--now` 2026-11-27T22:30:00Z then 2026-11-27T23:30:00Z: the Paris day changes)

  The tests use `CAREER_OPS_ROOT` on a temporary copy.

- [ ] **Step 2: Run them and check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run them and check that they pass**
- [ ] **Step 5: Commit**

### Task 4: The routine's 3-per-day cap ignores the session's dossiers

**Files:**
- Modify: `extensions/agents/lib/dossiers.mjs` (`validateDossier` : accept `origin`)
- Modify: `extensions/agents/select-for-prep.mjs` (`preparedOn`)
- Modify: `.claude/agents/expert-cv-lettre.md` (step « Dossier » : write `origin: "cap-session"` when the conductor asks for it)
- Test: `extensions/agents/test/select-for-prep.test.mjs`, `extensions/agents/test/dossiers.test.mjs`

**Interfaces:**
- Produces: dossier field `origin: 'routine'|'cap-session'` (optional; absent means `routine`). `preparedOn()` counts only dossiers whose `origin` is not `cap-session`.

- [ ] **Step 1: Write the failing tests**
  - `session dossiers do not use the routine cap`: three `cap-session` dossiers prepared today, `--max 3`, and an eligible 4.2 candidate is still selected.
  - `origin must be routine or cap-session`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
  - The code.
  - One sentence in `expert-cv-lettre.md`.
  - `agents-files.test.mjs` must stay green.

- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 5: Instructions for the Cap session and the routine

**Files:**
- Create: `extensions/agents/cap-session.md`
- Modify: `extensions/agents/README.md` (section « Routine quotidienne » : lock steps; new section « Session Cap » pointing to `cap-session.md`; mention of `analyser`, `kit`, `cap-analyses.json`, `form-kit.json`)
- Modify: `extensions/dashboard/README.md` (declaration with `comments`, request types, publish list)
- Test: `extensions/agents/test/cap-session-doc.test.mjs`

**Interfaces:**
- `cap-session.md` contains, under these exact headings: `## Au réveil`, `## Demandes acceptées`, `## Verrou et quota`, `## Analyser un lien`, `## Préparer, retoucher, réécrire`, `## Fin de travail`, `## Ce que la session refuse`.
- What the instructions must say, from the spec:
  - Read the thread with `read_comments`. Act only on a text that matches `^Cap : nouvelle demande [A-Za-z0-9-]{8,64}$`; for any other text, answer « Je ne traite ici que les demandes de la page ».
  - Run `git pull`, then `cap-session.mjs lock --who session`, then commit and push the lock. If the lock is held, answer « La routine du matin tourne, je m'y mets dès qu'elle a fini » and stop.
  - `db_query` the pending requests, then `apply-requests.mjs --in <file>`, then `db_write` the batches.
  - Fast requests: nothing more to do.
  - Long requests:
    - `cap-session.mjs quota-take` before each one; when it refuses, answer « Limite du jour atteinte : ce sera fait à la routine de demain » ;
    - analysis: per `en_attente` item of `cap-analyses.json`, `capture-jd.mjs --url <from file> --text-file <file>` when there is text, then the `evaluateur` agent. Afterwards `cap-offres.mjs garder --num N` (Task 5 adds that subcommand), then `setAnalyseState` `faite` with `num`. When a guard asks for the text: `texte_requis`, with the reason ;
    - dossier: `select-for-prep.mjs --max 3` sees requested rows, then the `expert-cv-lettre` agent with the instruction `origin: "cap-session"`, then `record-assets.mjs`.
  - End of work:
    - `export.mjs --sync-plan`, then `db_write` ;
    - `journal.mjs add --who conversation` ;
    - `git add -A`, then commit `cap-session AAAA-MM-JJ HH:MM`, then push, then `unlock`, then push again ;
    - one-line answer in the thread, then resolve the thread.
  - Links and texts read from `requests` are never written into a command: always through a file.
- In `README.md`, the routine takes the lock as its first step (`lock --who routine`). If the session holds it, the routine waits up to 30 minutes in 5-minute steps, then writes the failure `verrou|session Cap en cours`. The routine releases the lock at the end.
- Add the subcommand `cap-offres.mjs garder --num N`, which sets `par_candidat: {verdict:'garde', at}` (Modify: `extensions/agents/cap-offres.mjs`, test in `extensions/agents/test/cap-offres.test.mjs`).

- [ ] **Step 1: Write the failing tests**
  - `cap-session.md has the seven sections and the fixed comment pattern` (reads the file, checks each heading and the regex string written as-is).
  - `cap-offres garder sets par_candidat garde`.

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Write the documents and the subcommand**
- [ ] **Step 4: Check that they pass**, including `agents-files.test.mjs`.
- [ ] **Step 5: Commit**

### Task 6: Page shell, native style, four tabs

**Files:**
- Modify: `extensions/dashboard/page/index.html`, `page/css/app.css` (rewrite), `page/js/app.js`, `page/js/ui.js`
- Delete: `page/js/screens/matin.js`, `page/js/screens/accueil.js`, `page/js/screens/suivi.js`, `page/js/palette.js`, and their tests (`test/page/palette.test.mjs`, the old-screen parts of `test/page/screens.test.mjs`, which is replaced by the new files of tasks 8 to 12)
- Create: `page/js/screens/aujourdhui.js`, `page/js/screens/candidatures.js`, `page/js/screens/documents.js` (minimal stubs in this task: title plus `CapUI.gate`)
- Test: `extensions/dashboard/test/page/shell.test.mjs`, `test/page/smoke.test.mjs` (update)

**Interfaces:**
- Produces:
  - `ROUTES=['aujourdhui','offres','candidatures','documents']`.
  - `LEGACY={accueil:'aujourdhui', suivi:'candidatures', messages:'candidatures', candidatures:'candidatures'}`. The old `#accueil` hash redirects with `history.replaceState`.
  - Each screen is `Screens.<route> = {render(root, state, ctx)}`.
  - New `CapUI` helpers:
    - `logo(name) -> {initials, bg}`: two letters, background picked by a stable hash among 10 colours, each 4.5:1 against white;
    - `rowHtml({logo, title, sub, pill, href|attrs})`;
    - `groupHtml(title, rowsHtml)`;
    - `pillHtml(text, tone:'good'|'warn'|'neutral'|'acc')`;
    - `segHtml(name, items:[{id,label,count}], current)`;
    - `chipsHtml(...)`.
  - `CapApp.openApp(num)` opens the offer sheet from any tab.
- Layout:
  - mobile: floating tab bar at the bottom (62 px high, 14 px margins, 31 px radius) ;
  - from 900 px: 248 px sidebar ;
  - large titles 34 px, weight 800.

- [ ] **Step 1: Write the failing tests**
  - `four tabs and legacy hashes`: `#accueil` → `#aujourdhui`, `#suivi` → `#candidatures`.
  - `tab bar at 390px, sidebar at 1280px`.
  - `long names ellipsize at 390px`: a row with an 80-character title has `scrollWidth <= clientWidth` on the row and `text-overflow: ellipsis`.
  - `no candidate name, email or phone in the DOM`: the fixture `profile.yml` values are absent from `document.body.innerText`.
  - `logo colour is stable and passes 4.5:1`.

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement** (CSS rewrite from the Global Constraints tokens; remove the boot morning screen)
- [ ] **Step 4: Run `smoke.test.mjs` and `shell.test.mjs`**: PASS
- [ ] **Step 5: Commit**

### Task 7: Waking Claude (`CapWake`) and returning request ids

**Files:**
- Create: `extensions/dashboard/page/js/wake.js`, loaded after `data.js`
- Modify: `page/js/data.js`:
  - each `request*` now resolves `{id}` ;
  - new writers `requestAnalyse(url, text?)` and `requestKit(key, value)` ;
  - `pendingOf` and the pending entries also carry `id`.
- Modify: `test/page/fake-claude.js`: a `comments` namespace with `canSendToClaude()` (settable state `window.__fake.comments.can`), `anchorFor(el)`, `sendToClaude(t)` (logged in `window.__calls`, can fail with a given `code`).
- Test: `extensions/dashboard/test/page/wake.test.mjs`, `test/page/data.test.mjs`

**Interfaces:**
- Produces:
  - `CapWake.status() -> Promise<'available'|'writers_only'|'no_session'|'off'|'none'>`: `'none'` when `claude.use('comments')` resolves `null`.
  - `CapWake.after(requestPromise, anchorEl) -> Promise<{id, woke:boolean, reason:string|null}>`:
    1. wait for the request;
    2. when `status()` is `'available'`, call `sendToClaude({anchor: await anchorFor(anchorEl), text: 'Cap : nouvelle demande ' + id})` ;
    3. on any refusal, `woke:false`.

    The caller shows « Envoyée à Claude » when `woke`, else « Ce sera fait à la routine de demain matin ».
  - Exact text `'Cap : nouvelle demande ' + id`.
  - Every request a screen writes goes through `CapWake.after`, quick gestures included (`status`, `relance`, `valider`, `devalider`, `remettre`, `ecarter`, `remettre_url`, `contacte`, `kit`), as the spec asks. Tasks 8 to 12 call it at each gesture.
  - At most one `sendToClaude` per request id, even after a double tap. Taps are serialised on the key `wake:<type>:<ref|url>`, and a request for the same `type`/`ref` still pending in the last 60 s reuses its id without writing again.
- Declaration to add (README and Task 14): `"comments": {}`.

- [ ] **Step 1: Write the failing tests**
  - `wake sends the fixed text once`.
  - `double tap writes one request and one wake`.
  - `wake falls back without a second request`: `can='no_session'`, and also `sendToClaude` failing with `claude_unavailable`. One document in `requests`, `woke:false`.
  - `requestAnalyse validates https before writing`.
  - `requestKit writes key and value`.

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 8: Aujourd'hui screen

**Files:**
- Modify: `page/js/screens/aujourdhui.js`
- Create: `page/js/soucis.js`, loaded before the screens, exposing `CapSoucis`
- Test: `extensions/dashboard/test/page/today.test.mjs`

**Interfaces:**
- Produces: `CapSoucis.list(state, ctx, now) -> [{gravite:1|2|3, titre, action}]`, sorted from most to least serious (1 = the most serious). Sources, with their exact titles:
  - `routine.echecs` non-empty, gravite 2: « La routine de ce matin a eu un souci », action = the first `cause` ;
  - routine not run, one hour after `routine.heure`, Paris day, gravite 1: « La routine n'a pas tourné ce matin » ;
  - `generated_at` older than 26 h, gravite 1: « Les données ont plus d'un jour » ;
  - Outlook (`ctx.outlook`) unavailable or refused, gravite 3: « Outlook n'est pas connecté » ;
  - `CapWake.status()` not `available`, gravite 2: « Claude ne peut pas être réveillé depuis la page » ;
  - request `rejected` with `applied_at` after `visit.at`, gravite 2: « Une demande a été refusée », action = the `reason`.
- Content, top to bottom: the banner (when list ≥ 1: title of the first, its action, « Voir les N soucis » when N > 1), the « Cette semaine » block, the two figures, the next interview, the « Réponses des recruteurs » group, then « Meilleures offres du moment ».
- « Cette semaine » (`snap.bilan`):
  - four bars : « Annonces vues », « Gardées au filtre », « Évaluées en détail », « Notées 4/5 ou plus », each bar's width proportional to « vues » ;
  - then the line « Ce matin : X vues, Y gardées, Z évaluées, W à 4/5 ou plus. ».
- The two figures: « candidatures envoyées », and « relances à faire » (`followups_due.length`).
- The next interview: the first Outlook calendar event within 14 days, through the existing `CapUI.upcomingEvents`.
- « Réponses des recruteurs »: `CapUI.proposals.open(snap)`, with « Confirmer » and « Ignorer » (current behaviour).
- « Meilleures offres du moment »: 3 at most, from apps kept as `Evaluated`, sorted by score.
- Desktop from 900 px: left column = banner, answers, interview ; right column = week, figures, offers.
- An empty block is not shown.

- [ ] **Step 1: Write the failing tests**
  - `soucis orders by gravite and words titles exactly`
  - `today shows week bars from bilan`
  - `today without bilan hides the week block`
  - `confirm proposal writes status request and handled`
  - `no banner when all is well`
  - `two columns at 1280px`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 9: Offres screen and the paste field

**Files:**
- Modify: `page/js/screens/offres.js` (rewrite)
- Test: `extensions/dashboard/test/page/offres.test.mjs`

**Interfaces:**
- Consumes: `CapUI.rowHtml/segHtml/pillHtml`, `CapWake.after`, `CapData.requestAnalyse`, `snap.analyses` (Task 2).
- Layout:
  - Segments « À décider », « À vérifier », « Écartées » with their counts (existing `isADecider`, `verdictOf`, `ecartees_triage` rules).
  - Chips « Meilleure note » (default), « Plus récentes », « Dossier prêt ».
  - Group « Nouvelles depuis hier » (`first_seen_at` in the last 24 h or after `visit.at`), then « Toutes ».
  - A row is: logo, role, `entreprise, ville` and a short state (« dossier prêt », « envoyée »), score pill (good from 4.0 up).
- Paste field at the top:
  - one `<input type=url>` labelled « Coller le lien d'une offre » ;
  - an « Ajouter le texte de l'annonce » disclosure that shows a `<textarea>` ;
  - an « Analyser » button.

  Validation is done before writing (https). Then `CapWake.after(requestAnalyse(url, text), button)`.
- Rows of `snap.analyses` with state `en_attente`/`en_cours` and pending `analyser` requests: shown at the top as « Analyse en cours ». A `texte_requis` row is shown as « Colle le texte de l'annonce » and opens a small sheet with the `textarea`, which writes `requestAnalyse(url, text)`. A `refusee` row shows its reason.
- Écartées: « Remettre ». À vérifier: « Garder » / « Écarter » (existing writers).
- Desktop from 900 px: two columns, the list and the sheet (`CapFiche.mount(panelEl)`, Task 10).

- [ ] **Step 1: Write the failing tests**
  - `segments show counts`
  - `paste field rejects http link before writing`
  - `paste writes analyser and wakes`
  - `analysis rows show en cours and texte requis`
  - `texte requis sheet sends text`
  - `split view at 1280px`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 10: The lighter offer sheet

**Files:**
- Modify: `page/js/screens/fiche.js` (rewrite)
- Test: `extensions/dashboard/test/page/fiche.test.mjs`

**Interfaces:**
- Produces:
  - `CapFiche.open(num)`: a full-screen sheet on mobile.
  - `CapFiche.mount(panelEl)` and `CapFiche.show(num)`: the right-hand panel on desktop.
  - `CapFiche.refresh(state)`.
- Blocks, in this order:
  1. Back, « Voir l'annonce » (`safeHref(a.url)`).
  2. Logo, role, company, score pill.
  3. Fact chips:
     - location, with « hybride » or « télétravail » when `a.location` says so;
     - contract, when the report gives it;
     - `a.salary`, or « Salaire non publié »;
     - age (`CapUI.ageBadge`).
  4. Actions, by state:
     - no dossier: « Préparer le dossier ». Under 4.0, first a confirmation « Note X/5, sous ton seuil de 4 : préparer quand même ? ». Then `CapWake.after(requestPrepare)`.
     - dossier `pret`, not validated: « Valider » (`requestValidate`) and « Retoucher » (text field, then `CapWake.after(requestRetouche)`).
     - validated: « J'ai postulé » (`requestStatus(num,'Applied')`, woken) and the discreet link « Annuler la validation ».
     - sent: status pill and date. When a follow-up is due: « Relancer » (shows the follow-up text with « Copier », then « J'ai relancé »).
     - request in progress: the state of `pendingOf` (« Envoyée à Claude », « En cours », « Refusée : <raison> »).
  5. « Ton dossier »: CV and letter thumbnails (first image of `cv_pages` / `letter_pages`), which open the viewer (current `VIEWS`) with « Télécharger ».
  6. « Pour le formulaire », one row per item, tap to copy (`CapUI.copyText`, toast « Copié »):
     - Disponibilité (`kit.notice`);
     - Prétentions (`kit.salary_sentence`);
     - Mobilité (`kit.mobility`);
     - Source (`dossier.source_choice`);
     - « Pourquoi {entreprise} ? » (the « Pourquoi » answer from `answers`, or `why`);
     - then the `answers` with `origin:'annonce'`.

     A missing value gives a « À remplir » field, then `CapWake.after(requestKit(key, value))` for the three kit keys. Under « Pourquoi », the link « Réécrire avec mes mots » (`requestWhy`, woken). One version per answer: `a`, never `a_short`.
  7. « À savoir avant d'envoyer »: « Pour toi : » + `report.strengths[0]` ; « À vérifier : » + `report.gaps[0]` (shown only when the value exists).
  8. « Contact »: recruiter (name or title), « Copier le message », « J'ai contacté » (`requestContacted`).
- Removed: kit of fixed fields, short/standard versions, strategy sheet, Google Maps location, explanatory texts, « rédigé par Claude » mentions, history and status menu.

- [ ] **Step 1: Write the failing tests**
  - `actions follow dossier state`: four fixtures, from no dossier to sent.
  - `prepare under 4 asks confirmation first`.
  - `form rows copy and missing value writes kit`.
  - `no a_short, no strategy, no map`.
  - `pourquoi rewrite link writes why and wakes`.
  - `desktop panel mount`.

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 11: Candidatures screen

**Files:**
- Modify: `page/js/screens/candidatures.js`
- Test: `extensions/dashboard/test/page/candidatures.test.mjs`

**Interfaces:**
- Layout:
  - A row of four figures: « envoyées » (status ≥ Applied), « entretien(s) » (Interview), « refus » (Rejected), « à relancer » (`followups_due`).
  - Group « À relancer »: date « Envoyée le … », age in days, « Relancer » button. The button opens the follow-up text with « Copier », then « J'ai relancé » (`CapWake.after(requestRelance)`).
  - Group « En cours »: Applied, Responded, Assessment, Interview, Offer, newest first, with a status pill.
  - Group « Terminées »: Rejected, Discarded, Hired, folded by default (`<details>`).
- A row opens `CapApp.openApp(num)`.
- Desktop: list and sheet in two columns.

- [ ] **Step 1: Write the failing tests**
  - `figures count statuses`
  - `relance flow copies text then writes relance`
  - `terminees folded`
  - `row opens the sheet`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 12: Documents screen

**Files:**
- Modify: `page/js/screens/documents.js`
- Test: `extensions/dashboard/test/page/documents.test.mjs`

**Interfaces:**
- Layout:
  - Segments « CV » and « Lettres » with their counts: apps with `cv_pages`, and dossiers with `letter_pages`.
  - Thumbnail grid: 2 columns on mobile, 4 to 6 from 900 px. Each card shows the first page image, the company and a state (« prêt, à relire », « validé », « envoyé le … » from `applied_on`), sorted newest first (`prepared_at`, otherwise `date`).
  - One tap opens the viewer, with « Télécharger » (`CapUI.downloadAsset`) and « Ouvrir l'offre » (`CapApp.openApp`).
- An app with no image is not shown.

- [ ] **Step 1: Write the failing tests**
  - `counts and order`
  - `viewer opens with download and open offer`
  - `grid columns at 390 and 1280`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Check that they pass**
- [ ] **Step 5: Commit**

### Task 13: Clean-up and full run

**Files:**
- Modify: `extensions/dashboard/README.md` (list of published files, screens), `page/index.html` (script order)
- Delete: the CSS, intents and helpers no longer used by any screen (`CapUI.intent.offerChip/suiviFilter…`, matin and palette styles)
- Test: everything

- [ ] **Step 1:** `grep -rn "CapMatin\|CapPalette\|Screens.accueil\|Screens.suivi" extensions/dashboard/page extensions/dashboard/test` → no result.
- [ ] **Step 2:** `node --test 'extensions/dashboard/test/**/*.test.mjs'` and `node --test 'extensions/agents/test/**/*.test.mjs'` → PASS. Also `node scripts/check-syntax.mjs` → no error.
- [ ] **Step 3:** Commit.

### Task 14 (controller): Go live

Not delegated, because it involves outside actions:
1. `read_declaration`, then `declare_capabilities` with the current declaration plus `"comments": {}`.
2. Publish `page/` with `publish_files` (`mode: "replace"`, since files were removed), after `list_files`.
3. Sync the snapshot (the new `bilan` and `analyses` fields).
4. Set up the Cap session and its `watch` on the page.
5. Check the wake with a real tap, done by the candidate.
6. In `career-data`, add the lock step to the routine instructions (`modes/_custom.md` → « Routine quotidienne »).
7. Merge only on the candidate's « fusionne ».
