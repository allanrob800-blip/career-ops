# Cap, évolution, livraison 1 : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** Cap trie les offres (gardée, à vérifier, écartée), ouvre la première visite du jour sur un écran du matin animé, montre un tableau de bord (Accueil), une liste d'offres propre (Offres) et un onglet Suivi qui remplace Messages, dans un style sobre inspiré d'Apple. L'heure de la routine et ses échecs sont visibles ; doublons, offres expirées et écartées de plus de 30 jours ne l'encombrent plus.

**Architecture :**
- **Registre** `data/cap-offres.json` (couche utilisateur, par n° du tracker) : champs de tri écrits par l'Évaluateur, verdict calculé par un script, première apparition, doublon, dernière revérification. Lib `extensions/agents/lib/cap-offres.mjs` et CLI `extensions/agents/cap-offres.mjs`.
- **Tri déterministe** `extensions/agents/lib/tri.mjs` + CLI `extensions/agents/tri.mjs`, règles lues dans `config/profile.yml` › `cap_tri`, distances par `extensions/agents/lib/geo.mjs` (API Adresse, cache `data/geocache.json`).
- **Instantané** : `extensions/dashboard/lib/cap-view.mjs` (tri, doublons, archivage 30 jours, écartées du triage) appelé par `buildSnapshot` ; `export.mjs` lit les nouveaux fichiers.
- **Demandes** : `remettre`, `ecarter`, `remettre_url` dans `apply-requests.mjs`.
- **Routine** : tri après l'Évaluateur, revérification des offres de plus de 10 jours (`extensions/agents/expirees.mjs`), statut de la routine (`routine-state.mjs mark-run`) avant l'envoi de l'instantané ; `select-for-prep.mjs` et `aging.mjs` ignorent les offres écartées ou à vérifier.
- **Page** : nouveau style, onglets Accueil / Offres / Suivi, écran du matin (`screens/matin.js`), `settings/visite` dans la base de la page, `screens/suivi.js` remplace `screens/messages.js`.

**Tech Stack :** Node 22 (`.mjs`, `node:test`), Playwright (tests de page), artefact claude.ai (base, page), sous-agents Claude Code.

**Spec :** `extensions/docs/specs/2026-12-04-cap-evolution-design.md`, en particulier « Règle transversale », §§ 1 à 5 et « Décisions après relecture ». La maquette validée (couche utilisateur, `data/maquettes/2026-12-04-cap-evolution.dc.html`, données fictives) fait foi pour la disposition, l'ordre des blocs et l'animation ; le contrôleur la donne aux tâches de page.

## Global Constraints

- Dépôt career-ops **public** : aucune donnée personnelle dans le code, les tests, les fixtures, les agents ou les commits. Fixtures : candidate fictive « Camille Test », ville de référence fictive « Villeville » (lat 47.5, lon -0.5), communes et entreprises fictives.
- Approche A : on ne modifie que `extensions/**` et `.claude/agents/**`. Aucun fichier système de career-ops ne change (`modes/*`, `*.mjs` à la racine, `templates/*`, `providers/*`).
- Racine des données par `getCareerOpsRoot()` (`path-resolver.mjs`). Tout test qui lance un script fixe `CAREER_OPS_ROOT` sur des fixtures ou un dossier temporaire.
- Seul `set-status.mjs` écrit un statut. Le tri ne change **jamais** le tracker. Seule une offre fermée passe en `Discarded` avec la note « offre fermée ».
- Écritures de fichiers : atomiques (fichier temporaire puis renommage), comme `routine-state.mjs`.
- **Rien de vide, rien d'inutile** : un bloc, une puce, un onglet sans donnée n'est pas rendu (pas de « aucune information », pas de zone grise). Seuls restent les messages d'état de la base (chargement, synchronisation incomplète, erreur). Un bouton d'action peut rester sans donnée.
- La note ne cache jamais une offre évaluée : seuls la famille et le lieu écartent (décision 1 de la spec).
- Requêtes externes : seulement des noms de communes vers `data.geopf.fr`, par `fetchJson` de `providers/_http.mjs` (proxy du cloud avec `CAREER_OPS_TRUST_PROXY_EGRESS=1`). Jamais un détail du candidat.

> Note du 2026-12-05 : `api-adresse.data.gouv.fr` est fermée ; l'hôte est désormais `data.geopf.fr` (voir la tâche 13b).
- Seuils : rayon et ville de référence lus dans `cap_tri` ; écartées et closes archivées après **30 jours** ; revérification des offres vues depuis plus de **10 jours**, au plus une fois tous les **7 jours** ; heure de routine par défaut **07:00**, bannière **2 h** après.
- Tout texte venant des fichiers ou de la base passe par `CapUI.esc`, toute URL par `CapUI.safeHref`. Interface en français.
- Style : police système (`-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Segoe UI", Roboto, sans-serif`), plus aucune police Google ; fond `#f2f2f7`, cartes blanches rayon 16 px, grands titres 34 px graisse 800, barre d'onglets translucide floutée en bas sous 900 px de large et colonne latérale au-dessus, commande segmentée. Accent par défaut `bleu` = `#0062c4` (un choix d'accent déjà enregistré est respecté). Cibles tactiles ≥ 44 px, contraste ≥ 4,5:1. Aucun élément propre à Apple (icônes SF Symbols, captures).
- `prefers-reduced-motion` ou la préférence `reduced_motion` : aucune animation, tout s'affiche d'un coup.
- Commande de test : `node --test 'extensions/dashboard/test/**/*.test.mjs' 'extensions/agents/test/**/*.test.mjs'`. Les tests de Messages partent avec l'écran ; les autres sont adaptés, jamais désactivés.
- Playwright : `executablePath: '/opt/pw-browsers/chromium'` (déjà dans `harness.mjs`) ; jamais `playwright install`.
- Les sous-agents d'implémentation ne lancent jamais `git checkout`, `switch`, `reset`, `stash` ni `rebase`.

## Review Focus

1. **Géocodage indisponible** (hôte refusé, réseau coupé, réponse sans résultat ou score faible) : l'offre va dans « À vérifier » avec « Lieu à situer : {commune} », jamais dans « Écartées » ; rien n'est mis en cache pour un échec ; `tri.mjs` sort avec `geocodage_echec: true` (test tâche 3).
2. **Première visite sans `settings/visite`** (base neuve, autre appareil jamais ouvert) : l'écran du matin ne montre que les dernières 24 h, pas les 30 offres d'un coup (test tâche 10).
3. **Remise puis nouveau tri** : une offre remise par le candidat (« choisi par toi ») reste gardée après un `tri.mjs run` ; un `ecarter` plus récent l'emporte sur un `remettre` plus ancien, et inversement (tests tâches 3 et 6).
4. **Doublons en chaîne ou croisés** (`#5 doublon de #3`, `#3 doublon de #5`, ou `#7 → #5 → #3`) : une seule carte, aucune boucle infinie, aucune ligne perdue (test tâche 5).
5. **`discard.log` abîmé** (ligne sans tabulation, date invalide, URL `javascript:`) : ligne ignorée, le reste s'affiche (test tâche 5).

---

## Contrat de données

### `data/cap-offres.json`

```json
{ "schema": 1, "items": { "12": {
  "first_seen_at": "2026-12-04T06:10:00.000Z",
  "tri": { "famille": "Famille A" , "metier": "Ingénieur commercial", "commune": "Bourg-Exemple",
           "terrain_region": "non", "verdict": "garde", "raison": null, "at": "2026-12-04T06:12:00.000Z",
           "par_candidat": null },
  "doublon_de": null,
  "verifiee_at": null } } }
```

- `famille` : le `nom` d'une famille de `cap_tri.familles`, `"autre"`, ou `null` (inconnue). `metier`, `commune` : chaînes ≤ 80 caractères ou `null`. `terrain_region` : `"oui"` (poste de terrain dont le secteur couvre la région), `"non"` (pas un poste de terrain, ou secteur hors région), `"inconnu"` (poste de terrain, secteur pas clair), ou `null`.
- `verdict` : `"garde" | "a_verifier" | "ecarte" | null` ; `raison` ≤ 120 caractères.
- `par_candidat` : `null` ou `{ "verdict": "garde" | "ecarte", "at": ISO }`. Le verdict **effectif** est `par_candidat.verdict` s'il existe, sinon `verdict`.
- Un item ou un champ invalide est ignoré à la lecture, jamais fatal.

### `config/profile.yml` (couche utilisateur)

```yaml
cap:
  routine_heure: "07:00"
cap_tri:
  familles:
    - { nom: "Famille A", intitules: ["Intitulé 1", "Intitulé 2"] }
  reference: { ville: "Villeville", lat: 47.5, lon: -0.5 }
  rayon_km: 30
  terrain: { region: "Région X", accepte: true }
```

### `data/routine-state.json`

Le fichier existant gagne `last_run: { "at": ISO, "echecs": [{ "etape": "…", "cause": "…" }] }` ; `employer_queries_last_run` est conservé à chaque écriture.

---

### Task 1 : registre `cap-offres`

**Files :**
- Create : `extensions/agents/lib/cap-offres.mjs`, `extensions/agents/cap-offres.mjs`
- Test : `extensions/agents/test/cap-offres.test.mjs`

**Interfaces :**
- Produces :
  - `capOffresPath(root: string) -> string`
  - `readCapOffres(root) -> { schema: 1, items: { [num: string]: Item } }` : fichier absent ou invalide → `{schema: 1, items: {}}` ; item invalide ignoré ; champ invalide → `null`.
  - `writeCapOffres(root, reg) -> void` (atomique)
  - `effectiveVerdict(item | undefined) -> 'garde' | 'a_verifier' | 'ecarte' | null`
  - `itemOf(reg, num: number) -> Item` (item existant ou neuf, tous champs `null`, inséré dans `reg`)
  - CLI, sortie JSON `{"ok": true}` ou `{"ok": false, "error": "…"}` et code 1 :
    - `set-tri --num N --famille <nom|autre> [--metier T] [--commune C] --terrain oui|non|inconnu` : écrit les champs de lecture, remet `verdict`, `raison`, `at` à `null` et garde `par_candidat` ;
    - `doublon --num N --of M` (`N ≠ M`, entiers > 0) ;
    - `verifiee --num N [--at ISO]`.

- [ ] **Step 1 : tests**
  - `readCapOffres` sur fichier absent, JSON cassé, `schema: 2` → `items` vide.
  - Un item avec `tri.verdict: "peut-etre"` et `commune` de 200 caractères → `verdict: null`, `commune: null`, autres champs gardés.
  - `effectiveVerdict({tri: {verdict: 'ecarte', par_candidat: {verdict: 'garde', at}}})` → `'garde'` ; `effectiveVerdict(undefined)` → `null`.
  - CLI `set-tri --num 12 --famille "Famille A" --commune "Bourg-Exemple" --terrain non` puis relecture : champs écrits, `verdict` `null` ; un `par_candidat` présent avant est conservé.
  - CLI `doublon --num 3 --of 3` → code 1, `error` non vide ; `--terrain peut-etre` → code 1.
- [ ] **Step 2 :** lancer `node --test extensions/agents/test/cap-offres.test.mjs` → échec (module absent).
- [ ] **Step 3 :** implémenter (modèle de lecture/écriture : `extensions/agents/routine-state.mjs` et `extensions/agents/lib/prep-requests.mjs`).
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(cap): registre data/cap-offres.json (tri, première apparition, doublons)`.

### Task 2 : géographie

**Files :**
- Create : `extensions/agents/lib/geo.mjs`, `extensions/agents/geo.mjs`
- Test : `extensions/agents/test/geo.test.mjs`

**Interfaces :**
- Produces :
  - `haversineKm(a: {lat, lon}, b: {lat, lon}) -> number`
  - `normCommune(name: string) -> string` : minuscules, sans accents, espaces réduits, sans code entre parenthèses (`"Saint-Exemple (99)"` → `"saint-exemple"`), et sans préfixe « cedex » ou numéro d'arrondissement.
  - `async geocodeCommune(name, { root, fetchJson, offline = false }) -> { coords: {lat, lon, label} | null, source: 'cache' | 'api' | 'erreur' | 'introuvable' }`
    - Cache `data/geocache.json` `{schema: 1, items: {"commune:<norm>": {lat, lon, label, at}}}`, lu puis écrit atomiquement ; seul un succès est mis en cache.
    - URL : `https://data.geopf.fr/geocodage/search?q=<encodeURIComponent(name)>&index=address&type=municipality&limit=1`. Résultat accepté si `features[0].properties.score >= 0.6` ; coordonnées = `geometry.coordinates` `[lon, lat]`.
    - `offline: true` ou exception réseau → `source: 'erreur'` (sans appel en mode `offline`).
    - `fetchJson` par défaut : celui de `providers/_http.mjs` ; injectable pour les tests.
  - CLI `node extensions/agents/geo.mjs commune "<nom>"` → JSON du résultat.

- [ ] **Step 1 : tests** (aucun accès réseau : `fetchJson` simulé)
  - `haversineKm({lat: 47.5, lon: -0.5}, {lat: 48.445, lon: -0.5})` entre 104,5 et 105,5.
  - `normCommune("  Saint-Éxemple (99) ")` → `"saint-exemple"`.
  - Score 0.9 → `source: 'api'`, coordonnées inversées correctement, cache écrit ; second appel → `source: 'cache'` sans appel.
  - Score 0.4 ou `features: []` → `source: 'introuvable'`, rien en cache.
  - `fetchJson` qui lève → `source: 'erreur'`, rien en cache.
- [ ] **Step 2 :** lancer `node --test extensions/agents/test/geo.test.mjs` → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(cap): distances et géocodage des communes avec cache`.

### Task 3 : tri

**Files :**
- Create : `extensions/agents/lib/tri.mjs`, `extensions/agents/tri.mjs`
- Test : `extensions/agents/test/tri.test.mjs`

**Interfaces :**
- Consumes : Task 1 (`readCapOffres`, `writeCapOffres`, `itemOf`), Task 2 (`geocodeCommune`, `haversineKm`).
- Produces :
  - `readTriRules(profileYaml: string) -> Rules | null` : `null` si `cap_tri` manque, si `reference.lat`/`lon` ne sont pas des nombres, ou si `rayon_km` n'est pas un nombre positif. `familles` vide est permis.
  - `decide(tri, coords: {lat, lon} | null, rules) -> { verdict, raison }`, appliqué dans cet ordre :

| Condition | verdict | raison |
|---|---|---|
| `famille === "autre"` | `ecarte` | `Autre métier : {metier ou "non précisé"}` |
| `famille === null` | `a_verifier` | `Métier à confirmer : {metier ou "non précisé"}` |
| `commune === null` et `terrain_region === "oui"` et `rules.terrain.accepte` | `garde` | `null` |
| `commune === null` | `a_verifier` | `Lieu inconnu : où se trouve le poste ?` |
| `coords === null` | `a_verifier` | `Lieu à situer : {commune}` |
| distance ≤ `rayon_km` | `garde` | `null` |
| `terrain_region === "oui"` et `rules.terrain.accepte` | `garde` | `null` |
| `terrain_region === "inconnu"` | `a_verifier` | `Poste de terrain : le secteur couvre-t-il {region} ?` |
| sinon | `ecarte` | `Hors zone : {commune}, {distance arrondie} km` |

  - CLI `node extensions/agents/tri.mjs run [--num N]... [--backfill] [--offline]` :
    - lignes du tracker en `Evaluated` (toutes, ou celles de `--num`) ;
    - pose `first_seen_at` s'il manque : maintenant, ou avec `--backfill` la date de la ligne du tracker à 12:00 heure de Paris ;
    - pour une ligne qui a des champs de tri (`famille` ou `commune` non nuls) : géocode la commune, applique `decide`, écrit `verdict`, `raison`, `at` ; `par_candidat` n'est jamais touché ;
    - sortie `{"garde": [n…], "a_verifier": [n…], "ecarte": [n…], "sans_tri": [n…], "geocodage_echec": bool}` (verdicts effectifs) ;
    - sans `cap_tri` valide : code 2, `{"error": "cap_tri absent ou invalide dans config/profile.yml"}`.

- [ ] **Step 1 : tests**
  - Une ligne de test par rangée du tableau de `decide`, avec la raison exacte. Exemple : commune à 105 km, `terrain_region: "non"` → `{verdict: 'ecarte', raison: 'Hors zone : Ville-Lointaine, 105 km'}`.
  - `readTriRules` : bloc absent → `null` ; `rayon_km: -3` → `null`.
  - CLI sur racine temporaire (tracker fictif de 3 lignes `Evaluated`, cache géo pré-rempli, `--offline`) : verdicts écrits ; ligne sans champs de tri dans `sans_tri` ; commune absente du cache → `a_verifier` et `geocodage_echec: true`.
  - Ligne avec `par_candidat: {verdict: 'garde'}` et une commune hors zone → reste dans `garde` après `run`.
  - `--backfill` : `first_seen_at` = date de la ligne à 12:00 Paris (`…T11:00:00.000Z` en hiver) ; un `first_seen_at` existant n'est pas changé.
- [ ] **Step 2 :** lancer `node --test extensions/agents/test/tri.test.mjs` → échec.
- [ ] **Step 3 :** implémenter (lecture YAML : `loadYaml` de `lib/yaml-document.mjs`, comme `extensions/dashboard/lib/snapshot.mjs` ; lignes du tracker : `parseTracker`/`trackerStatusByNum` déjà utilisés par `select-for-prep.mjs`).
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(cap): tri déterministe des offres (famille, lieu, terrain)`.

### Task 4 : statut de la routine

**Files :**
- Modify : `extensions/agents/routine-state.mjs`
- Test : `extensions/agents/test/routine-state.test.mjs` (existant, étendu)

**Interfaces :**
- Produces :
  - `readRunStatus(root) -> { at: string, echecs: [{etape, cause}] } | null`
  - `writeRunStatus(root, { at, echecs }) -> void`, qui conserve `employer_queries_last_run` ; `writeLastRun` conserve de même `last_run`.
  - CLI `mark-run [--at ISO] [--echec "étape|cause"]...` (sans `--at` : maintenant). `etape` et `cause` ≤ 120 caractères chacune, sans caractère de contrôle.

- [ ] **Step 1 : tests** : `mark-run --echec "Indeed|limite de débit"` puis `mark-employer-queries` → les deux champs présents ; `readRunStatus` sur un fichier sans `last_run` → `null` ; `--echec "sans-barre"` → code 1.
- [ ] **Step 2 :** lancer les tests → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(routine): heure et échecs du dernier passage dans routine-state.json`.

### Task 5 : instantané

**Files :**
- Create : `extensions/dashboard/lib/cap-view.mjs`
- Modify : `extensions/dashboard/lib/snapshot.mjs` (`buildSnapshot`), `extensions/dashboard/export.mjs` (`collectInput`), `extensions/dashboard/README.md` (« Contenu de l'instantané »)
- Fixtures : `extensions/dashboard/test/fixtures/root/data/cap-offres.json`, `…/data/discard.log`, `…/data/routine-state.json`, `cap`/`cap_tri` dans `…/config/profile.yml`
- Test : `extensions/dashboard/test/cap-view.test.mjs`, `extensions/dashboard/test/snapshot.test.mjs`, `extensions/dashboard/test/export.test.mjs`

**Interfaces :**
- Consumes : Task 1 (`readCapOffres`, `effectiveVerdict`), Task 4 (`readRunStatus`), `postingKey` de `url-key.mjs` (comme `extensions/agents/lib/posting-age.mjs`).
- Produces : nouveaux champs d'entrée de `buildSnapshot` : `capOffres` (les `items`), `discardLogContent` (texte), `routineState` (`readRunStatus` ou `null`). Sortie :
  - par app :
    - `tri: { verdict, raison, par_candidat: boolean } | null` (verdict effectif ; `null` pour une app non `Evaluated` ou sans tri) ;
    - `first_seen_at` ;
    - `commune` ;
    - `sources: [{ num, url }]` (seulement sur une carte fusionnée, lignes absorbées comprises).
  - `ecartees_triage: [{ url, company, role, raison, at }]`, dans sa propre partie de l'instantané, comme `proposals`.
  - `routine: { at, echecs, heure }` dans `snapshot/meta`, `heure` lue dans `cap.routine_heure` (défaut `"07:00"`, format `HH:MM`).
- Fonctions de `cap-view.mjs` :
  - `mergeDoublons(apps, capItems) -> apps`
    - Lien explicite seulement : la note de la ligne contient `doublon de #N` ou `republication de #N`, ou bien `capItems[num].doublon_de`.
    - La carte gardée est celle dont le statut est le plus avancé, dans l'ordre `Offer > Interview > Assessment > Responded > Applied > Speculative > Evaluated > Rejected > Discarded > SKIP` ; à égalité, le plus petit n°.
    - Une chaîne (`7 → 5 → 3`) ou un cycle (`3 ↔ 5`) donne une seule carte.
  - `archive(apps, now) -> apps` : retire les apps `Discarded`, `SKIP` ou `Rejected` dont `last_change` (sinon la date de la ligne) a plus de 30 jours, et les `Evaluated` au verdict effectif `ecarte` dont `tri.at` (ou `par_candidat.at`) a plus de 30 jours.
  - `triageDiscards(discardLogContent, scanHistoryContent, pipelineContent, apps, now) -> [...]`
    - Garde les lignes `{ISO}\t{url}\t{raison}` des 30 derniers jours, dont l'URL est en `https:`.
    - Retire les URL déjà au tracker ou en « Pending » dans `pipeline.md` (comparaison par `postingKey`), et ne garde que la dernière ligne par URL.
    - `company` et `role` viennent de `scan-history.tsv` (colonnes `company` et `title`, par `postingKey`), sinon l'hôte et `null`.
    - Au plus 50 entrées, les plus récentes d'abord ; chaque texte ≤ 120 caractères.

- [ ] **Step 1 : tests**
  - `mergeDoublons` :
    - `#5` noté `doublon de #3`, `#3` `Applied`, `#5` `Evaluated` → une carte `#3`, avec `sources` `#3` et `#5` ;
    - cycle `3 ↔ 5` → une carte ;
    - chaîne `7 → 5 → 3` → une carte.
  - `archive` : `Discarded` dont `last_change` a 31 jours → retirée ; 29 jours → gardée ; `Evaluated` `ecarte` dont `tri.at` a 31 jours → retirée.
  - `triageDiscards` :
    - lignes sans tabulation, date invalide ou `javascript:` → ignorées ;
    - URL déjà en « Pending » → absente ;
    - entreprise et poste lus dans `scan-history.tsv` ; sinon l'hôte.
  - `buildSnapshot` sur la fixture : `apps[i].tri`, `first_seen_at`, `meta.routine` (`heure: "07:00"` sans `cap.routine_heure`).
  - `export.mjs --summary` : tous les documents tiennent dans leur taille.
- [ ] **Step 2 :** lancer `node --test extensions/dashboard/test/cap-view.test.mjs extensions/dashboard/test/snapshot.test.mjs extensions/dashboard/test/export.test.mjs` → échec.
- [ ] **Step 3 :** implémenter et documenter les champs dans le README.
- [ ] **Step 4 :** relancer toute la suite → PASS.
- [ ] **Step 5 :** commit `feat(cap): tri, doublons, archivage et écartées du triage dans l'instantané`.

### Task 6 : demandes `remettre`, `ecarter`, `remettre_url`

**Files :**
- Modify : `extensions/dashboard/apply-requests.mjs`, `extensions/dashboard/README.md` (« 1. Appliquer les demandes »)
- Test : `extensions/dashboard/test/apply-requests.test.mjs`

**Interfaces :**
- Consumes : Task 1.
- Produces :
  - `{type: "remettre" | "ecarter", ref, created_at, state: "pending"}` :
    - la ligne doit être `Evaluated`, sinon le refus `only an evaluated offer can be sorted` ;
    - écrit `par_candidat = {verdict: "garde" | "ecarte", at: created_at}` ;
    - entre deux demandes, la plus récente par `created_at` l'emporte, même si elles sont appliquées dans le même passage.
  - `{type: "remettre_url", url, created_at, state: "pending"}` (sans `ref`) :
    - `url` en `https:`, ≤ 500 caractères, sans caractère de contrôle ;
    - elle doit figurer dans `data/discard.log` (refus `not in discard log`) et ne pas être déjà au tracker ni en « Pending » (refus `already in pipeline`) ;
    - ajoute `- [ ] {url} | {company} | {role}` à `data/pipeline.md`, après la dernière ligne `- [ ]` de la section « Pending » si elle existe, sinon à la fin. `company` et `role` viennent de `scan-history.tsv` ; s'ils manquent, la ligne est `- [ ] {url}`.
  - Une session par fichier, écrite une fois en fin de passage, atomiquement, comme `prepSession`.

- [ ] **Step 1 : tests**
  - `remettre` sur une ligne `Applied` → refusée avec la raison exacte.
  - `ecarter` à 10:00 puis `remettre` à 11:00 dans le même passage → `par_candidat.verdict === 'garde'`.
  - `remettre_url` :
    - URL absente du journal → `not in discard log` ;
    - cas valable → ligne ajoutée une seule fois, même avec deux demandes identiques ;
    - `javascript:` → refus de validation.
  - `--dry-run` n'écrit rien.
- [ ] **Step 2 :** lancer `node --test extensions/dashboard/test/apply-requests.test.mjs` → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(cap): demandes Remettre, Écarter et remise d'une offre du triage`.

### Task 7 : la routine ignore les offres écartées ou à vérifier

**Files :**
- Modify : `extensions/agents/select-for-prep.mjs` (`exclusion`, `loadInput`), `extensions/agents/aging.mjs`, `extensions/dashboard/apply-requests.mjs` (`PREP_REFUSAL`)
- Test : `extensions/agents/test/select-for-prep.test.mjs`, `extensions/agents/test/aging.test.mjs`, `extensions/dashboard/test/apply-requests.test.mjs`

**Interfaces :**
- Consumes : Task 1 (`readCapOffres`, `effectiveVerdict`).
- Produces :
  - `exclusion` rend `'tri ecarte'` ou `'tri a_verifier'` selon le verdict effectif. Un verdict `null` n'exclut rien : les anciennes lignes restent préparables.
  - `PREP_REFUSAL['tri ecarte']` = `offre écartée : remets-la d'abord` ; `PREP_REFUSAL['tri a_verifier']` = `offre à vérifier : garde-la d'abord`.
  - `aging` ignore ces lignes.

- [ ] **Step 1 : tests** : une ligne notée 4,5 au verdict `ecarte` n'est pas dans `candidates` ; la même avec `par_candidat: garde` y est ; `preparer` sur une ligne `a_verifier` → refus exact ; `aging` ne la cite pas.
- [ ] **Step 2 :** lancer les tests → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(routine): pas de dossier ni d'alerte pour une offre écartée ou à vérifier`.

### Task 8 : offres expirées

**Files :**
- Create : `extensions/agents/expirees.mjs`
- Test : `extensions/agents/test/expirees.test.mjs`

**Interfaces :**
- Consumes : Task 1.
- Produces : `node extensions/agents/expirees.mjs list [--today AAAA-MM-JJ]` → `{"items": [{num, company, url}]}`. Sont listées les lignes qui remplissent toutes ces conditions :
  - statut `Evaluated` ;
  - verdict effectif `garde`, `a_verifier` ou `null` ;
  - pas de dossier `validated_at` ;
  - `first_seen_at` (sinon la date de la ligne) a plus de 10 jours ;
  - `verifiee_at` est `null` ou a plus de 7 jours ;
  - URL `https:`.

  Elles sont triées par n°.

- [ ] **Step 1 : tests** : ligne de 11 jours → listée ; ligne de 9 jours → non ; ligne `verifiee_at` d'il y a 3 jours → non ; d'il y a 8 jours → oui ; ligne `ecarte` → non ; dossier validé → non.
- [ ] **Step 2 :** lancer `node --test extensions/agents/test/expirees.test.mjs` → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(routine): liste des offres à revérifier (plus de 10 jours)`.

### Task 9 : agents et routine (documents)

**Files :**
- Modify : `.claude/agents/evaluateur.md`, `.claude/agents/eclaireur.md`, `extensions/agents/README.md` (« Routine quotidienne », « Contrats de fichiers »)
- Test : `extensions/agents/test/agents-files.test.mjs` (existant, étendu)

**Interfaces :**
- Consumes : CLI des tâches 1, 3, 4 et 8.
- Produces :
  - **Évaluateur**, nouvelle étape après « Tracker » : lire dans l'annonce la famille (parmi `cap_tri.familles` du profil, sinon `autre`), le métier, la commune du lieu de travail et `terrain_region`. Puis lancer `node extensions/agents/cap-offres.mjs set-tri --num <n° du tracker> --famille … --commune … --terrain …`. L'Évaluateur ne décide pas du verdict.
  - **Éclaireur** : au triage, il applique aussi la famille et le lieu décrits dans `modes/_brief.md` du candidat. Ses sorties ne changent pas (Pending, ou `discard.log` avec la raison).
  - **README, routine** :
    - après l'étape 5 : `CAREER_OPS_TRUST_PROXY_EGRESS=1 node extensions/agents/tri.mjs run`, qui donne un Échec si `geocodage_echec` ;
    - puis les offres expirées : `node extensions/agents/expirees.mjs list`. Pour chaque offre, `check-liveness.mjs` (règles d'`AGENTS.md` › « Offer Verification »), puis `cap-offres.mjs verifiee --num N`. Une offre fermée : `node set-status.mjs --row <n°> Discarded --expect-status Evaluated --note "offre fermée"`. Un résultat incertain ne change rien ;
    - juste avant l'étape 8 : `node extensions/agents/routine-state.mjs mark-run` avec un `--echec` par étape en échec ;
    - le rattrapage unique : `tri.mjs run --backfill`, après un `set-tri` par ligne `Evaluated` existante, lu dans son rapport archivé.
  - **README, contrats de fichiers** : `data/cap-offres.json`, `data/geocache.json`, `last_run`.

- [ ] **Step 1 : tests** : `agents-files.test.mjs` vérifie que `evaluateur.md` cite `cap-offres.mjs set-tri` et que le README cite `tri.mjs run`, `expirees.mjs list` et `routine-state.mjs mark-run`.
- [ ] **Step 2 :** lancer → échec.
- [ ] **Step 3 :** écrire les textes.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `docs(agents): tri, offres expirées et statut de routine dans la routine`.

### Task 10 : page, socle (style, navigation, base, écran du matin)

**Files :**
- Modify : `extensions/dashboard/page/index.html`, `page/css/app.css`, `page/js/app.js`, `page/js/data.js`
- Create : `extensions/dashboard/page/js/screens/matin.js`
- Test : `extensions/dashboard/test/page/data.test.mjs`, `extensions/dashboard/test/page/screens.test.mjs`, `extensions/dashboard/test/page/fixtures.mjs`

**Interfaces :**
- Consumes : champs de la Task 5 dans l'instantané.
- Produces :
  - `CapData` :
    - `getState().visit` (`{at} | null`, et `visit_loaded: boolean`) ;
    - `saveVisit(iso) -> Promise` (document `settings/visite`, `{at}`) ;
    - `requestRemettre(num)`, `requestEcarter(num)`, `requestRemettreUrl(url) -> Promise`, sur le modèle de `requestStatus`, avec une seule demande en vol par cible.
  - Routes `['accueil', 'offres', 'suivi']`. Anciens liens : `candidatures → offres`, `messages → suivi`, tout autre lien → `accueil`. Libellés de la barre : Accueil, Offres, Suivi ; Suivi est caché quand aucune app n'a un statut envoyé.
  - `CapMatin.items(state, visitAt, now) -> { offres, verifier, reponses, ecartees }` :
    - `offres` : apps au verdict effectif `garde`, apparues après `visitAt`, triées par note décroissante ;
    - `verifier` et `ecartees` : idem pour `a_verifier` et `ecarte`, auxquelles s'ajoutent les `ecartees_triage` postérieures à `visitAt` ;
    - `reponses` : les `proposals` en attente, plus les e-mails Outlook d'une entreprise suivie reçus après `visitAt`, quand l'état Outlook est `ok` ;
    - `visitAt` `null` : seulement ce qui date des 24 dernières heures.
  - `CapMatin.shouldShow(state, now) -> boolean` : vrai si la visite enregistrée date d'un jour de Paris antérieur à aujourd'hui (ou n'existe pas) **et** si un des quatre groupes n'est pas vide.
  - Écran du matin : affiché en surcouche au-dessus des onglets, dans l'ordre de la spec § 1 (titre, « depuis ta visite de {jour, heure} », puis les quatre groupes), avec un groupe caché s'il est vide.
    - Les offres apparaissent une à une (décalage de 90 ms). Au-delà de 8 offres : « et {n} autres ».
    - Les écartées glissent vers la gauche, en fondu, avec leur raison.
    - Boutons « Voir mon tableau de bord » et « Revoir ».
    - En quittant l'écran (bouton ou onglet), `saveVisit(now)`. Une fermeture de la page pendant l'animation ne l'enregistre pas.
  - Feuille de style au style de la contrainte globale. Le lien Google Fonts est retiré d'`index.html`.

- [ ] **Step 1 : tests**
  - `data.test.mjs` :
    - `saveVisit` écrit `settings/visite` ;
    - deux `requestRemettre(12)` rapprochés ne donnent qu'une demande ;
    - `requestRemettreUrl` envoie `{type: 'remettre_url', url}`.
  - `screens.test.mjs` :
    - visite d'hier et une offre neuve → l'écran du matin est visible, l'offre y est ;
    - visite d'aujourd'hui → l'Accueil s'ouvre directement ;
    - sans visite, avec 30 offres anciennes et 1 offre des dernières 24 h → une seule offre listée ;
    - « Voir mon tableau de bord » → `settings/visite` écrit, Accueil affiché ;
    - mouvement réduit (`emulateMedia({reducedMotion: 'reduce'})`) → aucune animation CSS en cours ;
    - `#messages` mène à Suivi, `#candidatures` à Offres ;
    - aucun groupe vide n'a de titre dans le DOM.
- [ ] **Step 2 :** lancer `node --test extensions/dashboard/test/page/data.test.mjs extensions/dashboard/test/page/screens.test.mjs` → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer toute la suite de page → PASS (les tests de Messages sont réécrits à la Task 13).
- [ ] **Step 5 :** commit `feat(cap): nouveau style, onglets Accueil/Offres/Suivi et écran du matin`.

### Task 11 : Accueil

**Files :**
- Modify : `extensions/dashboard/page/js/screens/accueil.js`
- Test : `extensions/dashboard/test/page/screens.test.mjs`

**Interfaces :**
- Consumes : `snapshot/meta.routine`, `apps[].tri`, les listes actuelles de l'accueil (dossiers à relire, à envoyer, relances, statuts, entretiens).
- Produces, dans cet ordre, chaque bloc caché s'il est vide :
  1. **Fraîcheur et bannière.**
     - La ligne dit « Mis à jour aujourd'hui à 7 h 12 » (ou « hier à … », sinon « le 3 déc. à … »).
     - La bannière orange est `role="status"`. Elle s'affiche si `routine.at` n'est pas d'aujourd'hui (heure de Paris) alors qu'il est plus de `heure + 2 h`, ou si `routine.echecs` n'est pas vide.
     - Texte : « La routine de ce matin n'a pas tourné », ou « La routine de ce matin a échoué : {etape}, {cause} » (un échec par ligne).
  2. **Quatre chiffres.**
     - À décider : `Evaluated`, verdict effectif `garde` ou `null`, sans dossier validé.
     - Envoyées : `Applied` et suivants, `Speculative` compris, hors `Rejected`.
     - Réponses : `Responded`, `Assessment`, `Interview`, `Offer`.
     - Refus : `Rejected`.
     - Chaque chiffre ouvre la liste correspondante (filtre d'Offres ou de Suivi).
  3. **Barre des réponses** : envoyées réparties en sans réponse, en cours, refus et offre, avec la légende. Elle est cachée si rien n'a été envoyé.
  4. **Aujourd'hui** : les listes actuelles, plus « À vérifier ({n}) », qui mène à Offres.
  5. **Les plus intéressantes** : les 3 meilleures gardées non envoyées.
- La salutation et les anciens messages « rien à faire » disparaissent.

- [ ] **Step 1 : tests**
  - Fixture avec `routine.at` d'hier et une heure de test à 10:00 → bannière présente ; `routine.at` du jour, sans échec → pas de bannière.
  - Avec un échec, son texte exact est affiché.
  - Les chiffres comptent exactement les lignes de la fixture.
  - Base sans aucune candidature envoyée → ni barre ni chiffres envoyés.
  - Aucun bloc vide n'a de titre dans le DOM.
- [ ] **Step 2 :** lancer → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(cap): Accueil en tableau de bord (fraîcheur, chiffres, réponses, aujourd'hui)`.

### Task 12 : Offres et fiche

**Files :**
- Modify : `extensions/dashboard/page/js/screens/offres.js`, `extensions/dashboard/page/js/screens/fiche.js`
- Test : `extensions/dashboard/test/page/screens.test.mjs`

**Interfaces :**
- Consumes : Task 10 (`requestRemettre`, `requestEcarter`, `requestRemettreUrl`), Task 5 (`tri`, `sources`, `commune`, `ecartees_triage`).
- Produces :
  - **Liste.**
    - Elle montre les offres au verdict effectif `garde` ou `null`, triées par note.
    - Puces À décider, Prêtes, Envoyées et À évaluer, chacune cachée si elle est vide. La puce « Closes » disparaît.
    - La commande segmentée Liste / Carte n'est pas rendue en livraison 1.
  - **« À vérifier ({n}) »**, repliée : raison en une ligne, boutons « Garder » (`remettre`) et « Écarter » (`ecarter`).
  - **« Écartées ({n}) »**, repliée.
    - Elle regroupe les offres évaluées écartées, les `ecartees_triage`, et les lignes `Discarded`/`SKIP` non archivées. Raison de ces dernières : « Offre fermée » si la note contient « offre fermée », sinon « Refusée par toi ».
    - Bouton « Remettre » (`remettre` ou `remettre_url`), absent pour `Discarded`/`SKIP`.
    - Une demande en attente remplace le bouton par « Demandé ».
  - **Carte fusionnée** : la mention « vue sur {n} sites ».
  - **Fiche** : bloc « Lieu de travail » après l'en-tête, caché sans commune.
    - Il affiche la commune, la mention « ville seulement » et la distance si elle est connue.
    - Lien « Voir dans Google Maps » : `https://www.google.com/maps/search/?api=1&query=<encodeURIComponent(commune)>`.

- [ ] **Step 1 : tests**
  - Une offre `ecarte` n'est pas dans la liste, mais elle est dans Écartées avec sa raison.
  - « Garder » sur une offre à vérifier → une demande `remettre`, et le bouton devient « Demandé ».
  - Une ligne `Discarded` n'a pas de « Remettre ».
  - Une offre du triage → « Remettre » envoie `remettre_url`.
  - Une carte fusionnée affiche « vue sur 2 sites ».
  - Le lien Maps est encodé ; une commune `<img onerror>` est échappée.
  - Aucune puce vide n'est rendue.
- [ ] **Step 2 :** lancer → échec.
- [ ] **Step 3 :** implémenter.
- [ ] **Step 4 :** relancer → PASS.
- [ ] **Step 5 :** commit `feat(cap): Offres triées, À vérifier, Écartées et lieu de travail`.

### Task 13 : Suivi

**Files :**
- Create : `extensions/dashboard/page/js/screens/suivi.js`
- Delete : `extensions/dashboard/page/js/screens/messages.js` (et son `<section>` et son `<script>` dans `index.html`)
- Modify : `extensions/dashboard/page/index.html`, `extensions/dashboard/page/js/palette.js` (s'il cite Messages)
- Test : `extensions/dashboard/test/page/screens.test.mjs`, `extensions/dashboard/test/page/outlook.test.mjs`

**Interfaces :**
- Consumes : `CapOutlook.itemsOf`, `CapOutlook.rank`, l'état `ctx.outlook` (comme `messages.js`), `followups_due`, `proposals`, `CapData.requestRelance`, `CapFiche`.
- Produces : une carte par app envoyée (`Applied` et suivants, `Speculative` compris), la plus récente d'abord.
  - **Contenu de la carte :**
    - entreprise, poste, badge de statut ;
    - « envoyée le {jour} · il y a {n} jours » ;
    - recruteur (contact du dossier), s'il existe ;
    - **dernières nouvelles** : les 2 derniers e-mails Outlook de l'entreprise (expéditeur, objet, date, lien), puis une proposition de statut en attente ;
    - **prochaine relance** : date, texte à copier, « J'ai relancé » ;
    - date d'entretien (événement Outlook de l'entreprise à venir).
    - Chaque ligne est cachée si elle est vide.
  - **Filtres** : En attente (`Applied`, `Speculative`, `Responded`), Entretien (`Assessment`, `Interview`, `Offer`), Refus (`Rejected`), chacun caché s'il est vide.
  - Un toucher sur la carte ouvre la fiche. Le bouton « Marquer comme traité » de Messages disparaît, et les données `handled` existantes restent lues sans changement.

- [ ] **Step 1 : tests**
  - Fixture avec une app `Applied` et 3 e-mails de l'entreprise → 2 e-mails affichés, du plus récent au plus ancien.
  - Relance due → texte et bouton présents ; un clic → une seule demande `relance`.
  - Filtre Refus absent sans ligne `Rejected`.
  - Outlook en échec → la carte s'affiche sans « dernières nouvelles » et sans message d'erreur dans la carte.
  - `#messages` → Suivi.
- [ ] **Step 2 :** lancer → échec.
- [ ] **Step 3 :** implémenter ; retirer `messages.js` et ses tests, adapter ceux d'Outlook.
- [ ] **Step 4 :** relancer toute la suite → PASS.
- [ ] **Step 5 :** commit `feat(cap): onglet Suivi à la place de Messages`.

### Task 14 : mise en service (contrôleur, pas de sous-agent)

Pas de code. Ces actions touchent la couche utilisateur, l'environnement et l'artefact.

- [ ] Accès réseau : appeler `get_environment`, puis proposer `update_environment` avec `add_allowed_hosts: ["data.geopf.fr"]` (le candidat approuve). En cas de refus, le noter : le tri mettra les communes non situées dans « À vérifier ».
- [ ] `career-data` :
  - ajouter `cap` et `cap_tri` dans `config/profile.yml`, avec les choix déjà donnés par le candidat :
    - familles 1, 2 et 3 avec leurs intitulés ;
    - ville de référence, avec ses coordonnées géocodées ;
    - rayon de 30 km ;
    - terrain accepté pour sa région ;
  - recopier ces règles en prose dans `modes/_brief.md` ;
  - ajouter à `modes/_custom.md` les étapes nouvelles de la routine.

  Ce sont tous des fichiers de la couche utilisateur, modifiés avec l'accord déjà donné.
- [ ] Rattrapage :
  1. Un `set-tri` par ligne `Evaluated`, lu dans son rapport archivé, sans relire l'annonce.
  2. Puis `tri.mjs run --backfill`.
  3. Vérifier, ligne par ligne, que les offres hors cible déjà repérées avec le candidat sont écartées ou à vérifier, avec une raison lisible (la liste reste dans la couche utilisateur).
- [ ] `routine-state.mjs mark-run` (passage manuel), puis synchronisation complète (`extensions/dashboard/README.md` › « Synchronisation »).
- [ ] Republier la page Cap (`publish_files`, mode `replace`, tous les fichiers de `page/`), puis ouvrir la page pour vérifier l'écran du matin, l'Accueil, Offres et Suivi.
- [ ] Commit et push de `career-data` ; entrée de journal (`journal.mjs add`).
- [ ] Revue finale de branche, puis PR pour le candidat. La fusion attend son « fusionne ».
