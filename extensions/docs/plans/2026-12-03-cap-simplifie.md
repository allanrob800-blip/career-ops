# Cap simplifié : plan d'implémentation (lots 2 et 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** Cap passe à trois onglets (À faire, Offres, Messages). Chaque offre a une seule fiche, qui contient tout pour décider, postuler à la main (kit de copier-coller) et contacter le recruteur. La routine ne saute plus d'étape sans le dire.

**Architecture :**
- **Données.** Champs facultatifs nouveaux dans `data/dossiers.json` (contrat `extensions/agents/lib/dossiers.mjs`). Deux petits registres en plus : `data/prep-requests.json` et `data/routine-state.json`. Un bloc `form_kit` dans `config/profile.yml`.
- **Instantané.** `extensions/dashboard/lib/snapshot.mjs` exporte ces données. Il ajoute l'âge de l'annonce (calculé par une lib partagée `extensions/agents/lib/posting-age.mjs`), l'ATS déduit de l'URL et un bloc `kit` dans la méta.
- **Demandes.** Trois types de demande nouveaux dans `apply-requests.mjs` : `contacte`, `preparer` et `relance`. « J'ai envoyé » passe par `status` → Applied.
- **Page.** Les écrans `candidatures`, `planning`, `analytique` et `reglages`, ainsi que `charts.js`, disparaissent. `offres.js` devient la liste unique, et un nouveau `fiche.js` reprend et prolonge la fiche de `candidatures.js`. `accueil.js` devient « À faire ».
- **Agents.** L'Expert écrit `a_short`, `letter.text`, `source_choice` et `contact`. La routine (README et `_custom.md` du candidat) gagne la reprise d'Indeed, le rattrapage du lundi et l'alerte d'âge.

**Tech Stack :** Node 22 (`.mjs`, `node:test`), Playwright (tests de page), artefact claude.ai (db, assets), sous-agents Claude Code.

**Spec :** `extensions/docs/specs/2026-12-03-cap-simplifie-design.md`, à lire avec ce plan, en particulier la section « Décisions après relecture », qui tranche plusieurs points.

## Global Constraints

- Dépôt career-ops **public** : aucune donnée personnelle dans le code, les tests, les fixtures, les agents ou les commits. Les fixtures utilisent la candidate fictive « Camille Test ».
- Approche A : on ne modifie que `extensions/**` et `.claude/agents/**`. Aucun fichier système de career-ops ne change : `config/profile.example.yml`, `modes/*`, `*.mjs` à la racine et `templates/*` restent tels quels.
- Racine des données par `getCareerOpsRoot()` (`path-resolver.mjs`). Tout test qui lance un script fixe `CAREER_OPS_ROOT` sur des fixtures ou sur un dossier temporaire.
- Seul `set-status.mjs` écrit un statut. Les nouvelles demandes n'écrivent que dans `data/dossiers.json`, `data/prep-requests.json` ou `data/follow-ups.md`, toujours par écriture atomique (fichier temporaire puis renommage).
- Jamais d'envoi automatique. L'outil n'ouvre aucune page LinkedIn et n'achète aucune donnée. Une URL LinkedIn ne s'affiche que si son hôte est exactement `www.linkedin.com`, `linkedin.com` ou `fr.linkedin.com`, en `https:`.
- Longueurs **affichées** : réponse courte ≤ 250, réponse standard ≤ 500, note d'invitation ≤ 200, message après acceptation ≤ 500. Ce sont des repères : le compteur passe en orange au-delà, et rien n'est refusé.
- Bornes **dures** à l'export, pour la taille de l'instantané, avec un « … » final quand un texte est coupé : `a_short` 600, `letter.text` 6000, `contact.note` 600, `contact.message` 1500, `source_choice` 120, `contact.name` et `contact.title` 120.
- Seuils d'âge : orange si le dossier est prêt depuis plus de **3 jours** ; rouge si l'annonce a plus de **21 jours**, seulement quand l'âge vient d'une date de publication (jamais sur la base « vue le »).
- Texte copié = texte brut : aucun Markdown, des paragraphes séparés par une ligne vide.
- Tout texte venant des fichiers ou de la base passe par `CapUI.esc`, toute URL par `CapUI.safeHref` ou `CapUI.blobHref`.
- Interface en français. Le style reste celui de Cap aujourd'hui, sans nouveauté.
- Commande de test : `node --test 'extensions/dashboard/test/**/*.test.mjs' 'extensions/agents/test/**/*.test.mjs'`. Les tests des écrans supprimés partent avec eux. Ceux de l'Espace CV, de l'accueil et de la palette sont adaptés, jamais désactivés.
- Playwright : `executablePath: '/opt/pw-browsers/chromium'` (déjà dans `harness.mjs`) ; jamais `playwright install`.
- Les sous-agents d'implémentation ne lancent jamais `git checkout`, `switch`, `reset`, `stash` ni `rebase`.

## Review Focus

1. **Contact hostile ou mal formé** : `profile_url` en `javascript:`, un hôte sosie (`linkedin.com.evil.test`), un nom contenant `<img onerror>`. Le contact est écarté à l'export, ou bien son bouton est retiré. Le dossier reste affiché et rien ne s'exécute (tests aux tâches 1, 3 et 10).
2. **Copie refusée par le navigateur** (presse-papiers indisponible) : le message « Sélectionnez le texte » s'affiche et le texte est sélectionné. Aucune erreur non rattrapée (test à la tâche 9).
3. **Anciens liens** `#candidatures`, `#planning`, `#analytique`, `#reglages` (favoris, notification) : ils mènent à un écran valide. `#candidatures` mène à Offres. Aucune erreur dans la console (test à la tâche 6).
4. **Âge inconnu ou date absurde** (`posted_at` vide, dans le futur, ou non ISO) : aucun badge et aucune alerte rouge. Le tri par âge place ces offres en dernier (tests aux tâches 2 et 11).
5. **Double clic et demande impossible** : « J'ai envoyé », « J'ai relancé », « J'ai contacté » et « Préparer le dossier » écrivent une seule demande. Un `relance` sur une ligne non envoyée, ou un `contacte` sans contact, est rejeté avec sa raison (tests aux tâches 4 et 10).

---

## Contrats de données

### `data/dossiers.json` : champs facultatifs nouveaux

| Champ | Forme | Écrit par |
|---|---|---|
| `answers[].a_short` | chaîne | Expert |
| `answers[].origin` | `"annonce"` (question relevée dans l'annonce), sinon absent | Expert |
| `letter.text` | chaîne, texte brut de la lettre, paragraphes séparés par `\n\n` | Expert |
| `source_choice` | chaîne ou `null` | Expert |
| `contact` | `null` ou l'objet ci-dessous | Expert ; `contacted_at` par `apply-requests` |

```json
"contact": {
  "name": "Prénom Nom" | null, "title": "Talent Acquisition" | null,
  "profile_url": "https://www.linkedin.com/in/…" | null,
  "search_url": "https://www.linkedin.com/search/results/people/?keywords=…",
  "source_url": "https://…" | null, "found_at": "ISO" | null,
  "note": "≤ 200 conseillé", "message": "≤ 500 conseillé", "contacted_at": "ISO" | null
}
```

`validateDossier` ne change pas : un champ nouveau invalide ne rend jamais un dossier invalide. Il est écarté à l'export (décision 9 du spec).

### `data/prep-requests.json`

`{ "schema": 1, "items": { "<num tracker>": { "requested_at": "ISO" } } }`. Écrit par `apply-requests` (demande `preparer`), lu par `select-for-prep` et par l'instantané. Une seconde demande garde la première date.

### `data/routine-state.json`

`{ "schema": 1, "employer_queries_last_run": "AAAA-MM-JJ" | null }`. Lu et écrit par `extensions/agents/routine-state.mjs` (tâche 12).

### `config/profile.yml` : bloc `form_kit` (couche utilisateur)

```yaml
form_kit:
  driving_licence: "Permis B"          # exemple fictif (Camille Test)
  languages:
    - { name: "Allemand", level: "Courant (C1)" }
  notice: "1 mois"                 # absent : « {cover_letter.notice_period_days} jours »
  consents: { data_processing: "Oui", job_offers_email: "Non" }
  salary_digits: "42000"
  salary_sentence: "…"
```

Un champ absent n'apparaît pas dans le kit.

---

### Task 1 : Contrat des champs nouveaux du dossier

**Files :**
- Modify : `extensions/agents/lib/dossiers.mjs`
- Test : `extensions/agents/test/dossiers.test.mjs`

**Interfaces :**
- Produces :
  - `validateContact(c) -> string|null` : `null` quand le contact est valide ;
  - `isLinkedInProfileUrl(u) -> boolean` et `isLinkedInSearchUrl(u) -> boolean` ;
  - `setContacted(store, num, at) -> {ok, reason?}` ;
  - `purgeContact(store, num) -> boolean` (vrai quand un contact a été retiré).

- [ ] **Step 1 : Écrire les tests qui échouent**
  - `validateContact` :
    - accepte le contact complet du contrat, ainsi que `{name:null,title:null,profile_url:null,search_url,source_url:null,found_at:null,note,message,contacted_at:null}` ;
    - refuse `profile_url: 'javascript:alert(1)'`, `'https://linkedin.com.evil.test/in/x'`, `'http://www.linkedin.com/in/x'` et un `search_url` dont le chemin n'est pas `/search/results/people/` ;
    - refuse une `note` qui n'est pas une chaîne, un `found_at` non ISO et un caractère de contrôle dans `name`.
  - `isLinkedInProfileUrl` : vrai pour `https://www.linkedin.com/in/a-b`, `https://fr.linkedin.com/in/a-b/` et `https://linkedin.com/in/a-b` ; faux pour `/company/`, pour `/in/` vide et pour tout autre hôte.
  - `setContacted` :
    - pose `contact.contacted_at = at` et garde la première date ;
    - rend `{ok:false, reason:'no contact for this dossier'}` quand `contact` est absent ou nul, et `no dossier for this application` pour un numéro inconnu.
  - `purgeContact` : met `contact` à `null` et rend `true`. Rend `false` quand il n'y avait rien.
  - `validateDossier` : un dossier existant auquel on ajoute un `contact` invalide reste valide (`null`).

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/agents/test/dossiers.test.mjs`
  Expected : FAIL (`validateContact is not a function`).

- [ ] **Step 3 : Implémenter dans `dossiers.mjs`.** Les URL se testent avec `new URL()` (protocole `https:`, hôte dans l'ensemble exact, chemin). Pas de borne de longueur ici : les bornes sont à l'export. Mettre à jour le commentaire d'en-tête qui décrit le contrat.

- [ ] **Step 4 : Relancer les tests**
  Run : `node --test extensions/agents/test/dossiers.test.mjs`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(agents): optional contact, a_short and letter text in the dossier contract"`

### Task 2 : Âge de l'annonce et ATS (lib partagée)

**Files :**
- Create : `extensions/agents/lib/posting-age.mjs`
- Test : `extensions/agents/test/posting-age.test.mjs`

**Interfaces :**
- Produces :
  - `postedIndex(scanHistoryContent) -> Map(postingKey → 'AAAA-MM-JJ')` : colonne `posted_at` ; la clé vient de `postingKey` de `url-key.mjs`.
  - `pipelinePosted(pipelineContent) -> {byReport: Map(num → {url, posted}), byUrl: Map(postingKey → posted)}` : lignes `- [ ]` et `- [x]` ; `#NNN` donne le numéro de rapport ; `posted: AAAA-MM-JJ` donne la date.
  - `postingAge({urls, reportNum, evaluatedOn, index, pipeline, today}) -> {on, basis: 'publiee'|'vue', days} | null`.
  - `atsOf(url) -> 'workday'|'smartrecruiters'|'teamtailor'|'wttj'|'lever'|'greenhouse'|'ashby'|'workable'|null`.

- [ ] **Step 1 : Écrire les tests qui échouent**
  - Ordre des sources :
    - le `posted_at` de scan-history pour l'une des `urls`, ou pour l'URL de la ligne du pipeline `#reportNum`, l'emporte (`basis 'publiee'`) ;
    - sinon le `posted:` du pipeline ;
    - sinon `evaluatedOn`, avec `basis 'vue'` ;
    - `days = today − on`.
  - Comparaison par clé : `https://x.teamtailor.com/jobs/1?utm_source=a` retrouve `https://x.teamtailor.com/jobs/1`.
  - Rend `null` pour :
    - une date vide, non ISO ou dans le futur (on passe alors à la source suivante) ;
    - une absence de toute source, y compris `evaluatedOn`.
  - `atsOf` :
    - `myworkdayjobs.com`, `myworkdaysite.com` → workday ;
    - `jobs.smartrecruiters.com` → smartrecruiters ;
    - `*.teamtailor.com` et `carrieres.exemple-test.fr` (`/jobs/` sur un domaine propre) → `null`, sauf `teamtailor` dans l'hôte ;
    - `welcometothejungle.com` → wttj ;
    - `javascript:` → `null`.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/agents/test/posting-age.test.mjs`
  Expected : FAIL (module absent).

- [ ] **Step 3 : Implémenter `posting-age.mjs`.** Fonctions pures, sans lecture de fichier. Les colonnes de scan-history se lisent par l'en-tête (`url`, `posted_at`), pas par position.

- [ ] **Step 4 : Relancer les tests**
  Run : `node --test extensions/agents/test/posting-age.test.mjs`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(agents): posting age and ATS detection, shared by the snapshot and the routine"`

### Task 3 : Instantané (kit, âge, ATS, champs du dossier, demandes de préparation)

**Files :**
- Modify :
  - `extensions/dashboard/lib/snapshot.mjs` ;
  - `extensions/dashboard/lib/chunk.mjs` (`META_KEYS` gagne `'kit'`) ;
  - `extensions/dashboard/lib/report-summary.mjs` (en-tête facultatif `**Rémunération:**`) ;
  - `extensions/dashboard/export.mjs` (`collectInput` lit `data/prep-requests.json`) ;
  - `extensions/dashboard/README.md` (forme de l'instantané, bloc `form_kit`).
- Fixtures : `extensions/dashboard/test/fixtures/root/`
  - `config/profile.yml` gagne un `form_kit` de Camille Test ;
  - `data/dossiers.json` gagne un `contact`, des `a_short` et un `letter.text` ;
  - ajouter `data/scan-history.tsv` (une ligne avec `posted_at`) et `data/prep-requests.json`.
- Test : `extensions/dashboard/test/snapshot.test.mjs`, `export.test.mjs`, `report-summary.test.mjs`

**Interfaces :**
- Consumes : tâche 1 (`validateContact`), tâche 2 (`postingAge`, `atsOf`, `postedIndex`, `pipelinePosted`).
- Produces :
  - `snapshot.kit` : `[{key, label, value}]` dans cet ordre :
    - `first_name`, `last_name`, `email`, `phone`, `phone_intl` ;
    - `city`, `linkedin`, `driving_licence`, `languages` (une entrée par langue, `key: 'language'`, `label` = nom, `value` = niveau) ;
    - `years_experience`, `notice`, `consent_data`, `consent_offers` ;
    - `salary_digits`, `salary_sentence`.
  - `apps[i]` gagne `posted: {on, basis, days} | null`, `ats`, `via` (cellule Via du tracker, `null` si `—` ou vide), `salary` (rapport) et `prep_requested_at`.
  - `apps[i].dossier` gagne :
    - `answers[].a_short` et `answers[].origin` ;
    - `letter_text`, `source_choice` ;
    - `contact` (validé et borné, ou `null`).

- [ ] **Step 1 : Écrire les tests qui échouent**
  - Kit :
    - `Camille Test` → `first_name 'Camille'`, `last_name 'Test'` ;
    - `phone '06 12 34 56 78'` → `phone_intl '+33 6 12 34 56 78'` (et pas de `phone_intl` pour un numéro qui n'est pas français à 10 chiffres) ;
    - `linkedin 'linkedin.com/in/camille-test'` → `https://www.linkedin.com/in/camille-test` ;
    - sans `form_kit`, seules les entrées venant de `candidate` sont présentes ;
    - sans `notice`, on obtient `'30 jours'` depuis `cover_letter.notice_period_days: 30` ;
    - profil illisible → `kit: []`.
  - `apps[i].posted` reprend la date de scan-history de la fixture (`basis 'publiee'`). Une app sans source est en `basis 'vue'` avec sa date de tracker.
  - `apps[i].ats` : `'smartrecruiters'` pour une URL `jobs.smartrecruiters.com`.
  - Contact :
    - un contact au `profile_url` sosie → `dossier.contact === null`, et le reste du dossier est présent ;
    - une `note` de 700 caractères → 600 caractères finissant par `…`.
  - Statut fermé : la ligne en Rejected, Discarded ou SKIP a `dossier.contact === null`, même si le fichier en contient un.
  - `prep_requested_at` vient de `prep-requests.json`. Il vaut `null` quand le fichier est absent, invalide ou sans cette ligne.
  - `report-summary` : `**Rémunération:** 30-35 k€ + variable` → `salary` ; absent → `null`.
  - Export : la méta contient `kit`, et la taille d'un document reste sous la borne existante (test de `chunk` existant).

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/snapshot.test.mjs extensions/dashboard/test/report-summary.test.mjs extensions/dashboard/test/export.test.mjs`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter.** Le kit se lit dans `input.profileYaml` uniquement (jamais dans `cv.md`), avec `loadYaml`. Les valeurs du kit sont des chaînes sur une ligne, bornées à 300 caractères. `prep-requests.json` est lu par `export.mjs` comme `relances.json` (fichier absent ou invalide → `{}`).

- [ ] **Step 4 : Relancer toute la suite dashboard**
  Run : `node --test 'extensions/dashboard/test/*.test.mjs'`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): snapshot carries the form kit, posting age, ATS, recruiter contact and prep requests"`

### Task 4 : Demandes `contacte`, `preparer`, `relance` et purge des contacts

**Files :**
- Modify : `extensions/dashboard/apply-requests.mjs`
- Create : `extensions/agents/lib/prep-requests.mjs` (lecture et écriture atomique du registre)
- Test : `extensions/dashboard/test/apply-requests.test.mjs`

**Interfaces :**
- Consumes : tâche 1 (`setContacted`, `purgeContact`).
- Produces :
  - `readPrepRequests(root) -> {schema:1, items}` et `writePrepRequests(root, reg)` ;
  - les types de demande `contacte {ref}`, `preparer {ref}` et `relance {ref}`, avec la même enveloppe que les autres (`created_at`, `state`).

- [ ] **Step 1 : Écrire les tests qui échouent** (racine temporaire, comme les tests existants)
  - `contacte` pose `contacted_at = created_at`. Sans contact, la demande est rejetée (`no contact for this dossier`).
  - `preparer` :
    - écrit `items["7"].requested_at = created_at`, et une seconde demande garde la première date ;
    - est rejetée si la ligne n'est pas `Evaluated` (`only an evaluated offer can be prepared`) ou si un dossier `pret`/`a_verifier` existe déjà (`dossier already prepared`).
  - `relance` :
    - insère dans `data/follow-ups.md` la ligne `| <n> | <ref> | <jour de Paris de created_at> | <Company> | <Role> | Other |  | Relance faite (Cap) |` juste après la dernière ligne de tableau, avant les lignes `- next #…` ;
    - `n` = plus grand `num` existant + 1 (1 si aucun) ;
    - crée l'en-tête si le fichier n'existe pas ;
    - est rejetée si la ligne n'est ni `Applied`, ni `Responded`, ni `Assessment`, ni `Interview` (`not sent yet`) ;
    - `parseFollowups` de `followup-cadence.mjs` relit bien la ligne écrite.
  - Purge : à chaque passage hors `--dry-run`, les dossiers dont la ligne est en Rejected, Discarded ou SKIP perdent leur `contact`. Ce passage écrit le store même sans demande.
  - `--dry-run` n'écrit aucun des trois fichiers.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/apply-requests.test.mjs`
  Expected : FAIL (`unknown request type`).

- [ ] **Step 3 : Implémenter.**
  - `contacte` rejoint `DOSSIER_UPDATES`.
  - `preparer` et `relance` ont chacun une petite session, comme `dossierSession` : lecture au premier besoin, écriture unique en fin de passage, et rejet de toutes leurs demandes si l'écriture échoue.
  - Le statut courant vient de `trackerStatusByNum`, et Company/Role de `parseTrackerRow`.
  - La cellule Company/Role est nettoyée de `|` et des sauts de ligne.
  - Mettre à jour l'en-tête du fichier, qui liste les types.

- [ ] **Step 4 : Relancer les tests**
  Run : `node --test extensions/dashboard/test/apply-requests.test.mjs`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): contacte, preparer and relance requests; closed rows lose their recruiter contact"`

### Task 5 : `select-for-prep` met les demandes « Préparer le dossier » en tête

**Files :**
- Modify : `extensions/agents/select-for-prep.mjs`
- Test : `extensions/agents/test/select-for-prep.test.mjs`

**Interfaces :**
- Consumes : tâche 4 (`readPrepRequests`).
- Produces : `selectForPrep({…, requested})`, où `requested` est une `Map(num → requested_at)`. Chaque candidat gagne `requested: boolean`.

- [ ] **Step 1 : Écrire les tests qui échouent**
  - Une ligne Evaluated à 3,7 demandée passe **avant** une ligne à 4,6 non demandée.
  - Deux lignes demandées passent par `requested_at` croissant.
  - Une ligne demandée reste exclue si elle est Suspicious, sur un agrégateur, sans rapport, ou déjà `pret`/`a_verifier`. Elle porte alors la même raison qu'aujourd'hui.
  - Le plafond s'applique : avec `max 3`, deux dossiers déjà préparés aujourd'hui et deux demandes, une seule demande passe ; l'autre est `skipped` avec la raison de limite.
  - Une ligne non demandée sous 4,0 reste `score below 4.0`.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/agents/test/select-for-prep.test.mjs`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter.** Dans `exclusion`, le contrôle de note est sauté pour une ligne demandée. Le tri se fait d'abord par demandé (par `requested_at`), puis par note. Le CLI lit le registre.

- [ ] **Step 4 : Relancer les tests**
  Run : `node --test extensions/agents/test/select-for-prep.test.mjs`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(agents): offers the candidate asked to prepare come first, within the daily cap"`

### Task 6 : Trois onglets

**Files :**
- Modify :
  - `extensions/dashboard/page/index.html` (navigation, sections, scripts) ;
  - `page/js/app.js` ;
  - `page/js/palette.js` ;
  - `page/css/app.css` (règles des écrans supprimés et de la feuille « Plus »).
- Delete : `page/js/screens/analytique.js`, `planning.js`, `reglages.js` et `page/js/charts.js`.
- Test :
  - `extensions/dashboard/test/page/smoke.test.mjs` et `palette.test.mjs` ;
  - `screens.test.mjs` : supprimer les tests Analytique et Réglages, ainsi que les tests d'anneau, de KPI et de semaine de l'accueil.

**Interfaces :**
- Produces :
  - `CapApp.ROUTES = ['accueil', 'offres', 'messages']`. Libellés de navigation : « À faire », « Offres », « Messages ».
  - `CapApp.openApp(num)` mène à `offres` et ouvre la fiche, par `CapUI.intent.openApp`.
  - Les préférences déjà stockées (accent, animations réduites) restent appliquées, sans écran pour les changer.

- [ ] **Step 1 : Écrire ou adapter les tests**
  - Smoke :
    - le hash choisit l'écran parmi les trois ;
    - `#candidatures` mène à `offres` ; `#planning`, `#analytique`, `#reglages` et un hash inconnu mènent à `accueil`, sans erreur ;
    - sur mobile, la barre montre 3 onglets et pas de bouton « Plus ».
  - Palette :
    - la recherche couvre entreprises, postes, offres et **trois** écrans ;
    - Entrée sur « Acme » ouvre sa fiche dans Offres.
  - Un accent stocké « bleu » s'applique toujours au chargement.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/page/smoke.test.mjs extensions/dashboard/test/page/palette.test.mjs`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter.**
  - Retirer `EXTRA`, la feuille `#more-sheet` et ses gestionnaires.
  - `currentRoute` traduit `candidatures` en `offres`.
  - `screens/candidatures.js` reste chargé jusqu'à la tâche 8 : seul son enregistrement de route disparaît.

- [ ] **Step 4 : Lancer toute la suite de page**
  Run : `node --test 'extensions/dashboard/test/page/*.test.mjs'`
  Expected : PASS, une fois les tests des écrans supprimés retirés.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): three tabs (À faire, Offres, Messages); legacy hashes land on a valid screen"`

### Task 7 : Offres, liste unique avec puces

**Files :**
- Modify : `extensions/dashboard/page/js/screens/offres.js` (réécrit) et `page/js/data.js` (`pendingOf`)
- Test : `extensions/dashboard/test/page/screens.test.mjs` (section Offres)

**Interfaces :**
- Consumes : tâche 3 (`apps[i].posted`, `via`, `dossier`, `prep_requested_at`, `offers`).
- Produces :
  - `CapData.pendingOf(ref, type) -> {at} | null` : la plus récente demande en attente de ce type, celles de la page comprises ;
  - `CapUI.ageBadge(app) -> html` : à placer dans `ui.js`, partagé par la tâche 11.

- [ ] **Step 1 : Écrire les tests qui échouent**
  - Les puces, avec leur compte :
    - *À décider* : Evaluated sans dossier ;
    - *Prêtes* : dossier `pret`, `a_verifier` ou `a_refaire`, statut Evaluated ;
    - *Envoyées* : Speculative, Applied et la suite ;
    - *Closes* : Rejected, Discarded et SKIP ;
    - *À évaluer* (`snapshot.offers`) : cachée quand elle est vide.
  - La puce par défaut est *Prêtes* si elle n'est pas vide, sinon *À décider*.
  - Le tri se fait par note (par défaut) ou par date.
  - Une ligne affiche l'entreprise, ou « ? via Cabinet Nord » quand Company vaut `?`, ainsi que le poste, la note, le badge de dossier et le badge d'âge.
  - Badge d'âge :
    - « annonce de 28 jours » en rouge ;
    - « vue le 2 déc. » neutre quand `basis 'vue'`, même au-delà de 21 jours ;
    - aucun badge quand `posted` vaut `null`.
  - Un clic sur une ligne ouvre la fiche (dialogue `#app-detail`).
  - Une URL `javascript:` dans *À évaluer* n'est jamais un lien.
  - Les tests d'Offres existants (tri, lien https gardé) sont adaptés.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/page/screens.test.mjs --test-name-pattern Offres`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter**, en réutilisant `CapUI.rebuild`, `CapUI.gate` et les puces de `candidatures.js`.

- [ ] **Step 4 : Relancer les tests**
  Run : la même commande
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): one offers list with À décider / Prêtes / Envoyées / Closes chips and posting age"`

### Task 8 : La fiche (en-tête, Décision, Documents)

**Files :**
- Create : `extensions/dashboard/page/js/screens/fiche.js` (exposé sous `globalThis.CapFiche`)
- Delete : `page/js/screens/candidatures.js`, une fois son code repris.
- Modify : `page/index.html` (script), `page/css/app.css`
- Test : `screens.test.mjs`, dont les tests « Espace CV » sont repointés sur la fiche ouverte depuis Offres.

**Interfaces :**
- Consumes : tâches 3 et 7.
- Produces :
  - `CapFiche.open(num)` et `CapFiche.refresh(state)` ;
  - des blocs repliables, `<details class="fiche-block" data-block="…">`, avec les clés `head`, `decision`, `documents`, `kit`, `contact` et `suivi`. Les tâches 9 et 10 remplissent `kit`, `contact` et `suivi`.

- [ ] **Step 1 : Écrire les tests qui échouent**
  - L'ordre des blocs est respecté.
  - L'en-tête montre :
    - la note et la ligne « Pourquoi cette note » : deux forces puis deux écarts de `reports[]`, nettoyés par `CapUI.cleanBullet` ;
    - `salary` quand il est présent ;
    - l'âge ;
    - les liens « Voir l'offre » (https seulement) et « Rapport ».
  - Décision : « Valider pour envoi », « Demander une retouche » et « Refuser l'offre », avec le comportement actuel. Les tests existants de validation, de retouche, de refus et de double clic passent sur la fiche.
  - Documents :
    - « Voir le CV » et « Voir la lettre », avec les téléchargements existants ;
    - un bloc « Texte de la lettre », présent seulement avec `letter_text`, qui affiche les paragraphes, « N mots · N caractères » et un bouton « Copier » ;
    - « Pourquoi » et son remplacement, comme aujourd'hui.
  - Une offre sans dossier n'affiche ni Décision ni Documents.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/page/screens.test.mjs`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter.**
  - Déplacer `detailHtml`, `cvSpaceHtml`, `bindCvSpace`, `viewHtml`, `openDetail` et `refreshDetail` de `candidatures.js`, en gardant les noms de classes CSS que les tests lisent.
  - Le dialogue garde l'id `app-detail`.
  - Le compteur de mots découpe sur `\s+`. Le compteur de caractères compte les points de code.

- [ ] **Step 4 : Relancer les tests**
  Run : `node --test 'extensions/dashboard/test/page/*.test.mjs'`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): one sheet per offer with the letter's plain text to copy"`

### Task 9 : Le kit de copier-coller

**Files :**
- Modify : `page/js/screens/fiche.js`, `page/css/app.css`
- Test : `screens.test.mjs` (section Kit)

**Interfaces :**
- Consumes : tâche 3 (`snapshot.kit`, `dossier.answers[].a_short/origin`, `source_choice`, `message`, `app.ats`) et tâche 8 (bloc `kit`).

- [ ] **Step 1 : Écrire les tests qui échouent**
  - **Champs fixes.**
    - Une ligne par entrée du kit (libellé, valeur, « Copier »), dans l'ordre de `snapshot.kit`.
    - Un kit vide donne une partie « champs fixes » absente.
    - La copie de `phone_intl` met exactement `+33 6 12 34 56 78` dans le presse-papiers.
  - **Partie propre à l'offre.**
    - Chaque réponse type a deux versions, « Courte » (`a_short`) et « Standard » (`a`), chacune avec un compteur « 187 / 250 » ; le compteur reçoit `.over` au-delà de la borne.
    - Une réponse sans `a_short` ne montre que la version standard.
    - Les questions `origin 'annonce'` passent en premier, sous « Questions de l'annonce ».
    - « Comment avez-vous connu ce poste ? » affiche `source_choice` quand il est présent.
    - « Message au recruteur » affiche `message`.
    - La prétention salariale reprend `salary_digits` et `salary_sentence` du kit.
  - **Texte copié.**
    - Une réponse qui contient `**gras**` et `- puce` est copiée sans `**` ni `- ` en début de ligne.
    - Un refus du presse-papiers affiche « Sélectionnez le texte » et sélectionne le texte.
  - **Alerte ATS.**
    - `ats 'workday'` ou `'smartrecruiters'` affiche « Workday / SmartRecruiters remplissent votre parcours depuis le CV : relisez chaque champ ».
    - Toujours : « Ne cliquez pas sur Envoyer avant d'avoir relu ».
  - **Valeurs hostiles** (`<img onerror>` dans une réponse ou dans le kit) : affichées comme du texte.
  - À 360 px : aucun débordement horizontal, et toutes les commandes font au moins 44 px.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/page/screens.test.mjs --test-name-pattern Kit`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter `plainText(s) -> string` dans `ui.js`.** La fonction retire `**`, `__`, les marqueurs de puce en début de ligne et les `#` de titre. Elle réduit les lignes vides multiples à une seule. La copie passe par `CapUI.copyText` (existant).

- [ ] **Step 4 : Relancer les tests**
  Run : la même commande
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): copy-paste kit with short and standard answers, counters and an ATS warning"`

### Task 10 : Recruteur et Suivi

**Files :**
- Modify : `page/js/screens/fiche.js` et `page/js/data.js`
- Test : `screens.test.mjs` (sections Recruteur, Suivi) et `data.test.mjs`

**Interfaces :**
- Consumes : tâche 3 (`dossier.contact`, `followups_due[].text`, `apps[i].next_followup`, `prep_requested_at`), tâche 4 (types de demande) et tâche 7 (`pendingOf`).
- Produces : `CapData.requestContacted(ref)`, `CapData.requestPrepare(ref)` et `CapData.requestRelance(ref)`.

- [ ] **Step 1 : Écrire les tests qui échouent**
  - **Recruteur.**
    - Le bloc montre le nom, la fonction, la source et la date.
    - Le bouton « Ouvrir le profil » (lien `target="_blank" rel="noopener noreferrer"`) apparaît seulement si `isLinkedInProfileUrl`. Sinon, c'est « Chercher sur LinkedIn », vers `search_url`.
    - Note d'invitation : compteur sur 200. Message : compteur sur 500. Chacun a son bouton « Copier ».
    - « J'ai contacté » écrit une seule demande `contacte`, même sur un double clic, et affiche « Contacté le … ». Il est caché quand `contacted_at` est posé.
    - Sans `contact`, le bloc est absent.
    - Un hôte sosie dans la page (contournant l'export) n'est jamais rendu comme lien.
  - **Suivi.**
    - Le bloc montre le statut, l'historique (existant) et la prochaine relance.
    - « J'ai envoyé » n'apparaît que pour une ligne Evaluated. Il écrit une seule demande `status` → Applied et affiche « Envoi enregistré ».
    - Le texte de relance de `followups_due` s'affiche avec « Copier ».
    - « J'ai relancé » n'apparaît que pour une ligne envoyée ; il écrit `relance`.
    - « Préparer le dossier » n'apparaît que pour une ligne Evaluated sans dossier et sans `prep_requested_at`. Il écrit `preparer`, puis affiche « Demandé, il sera prêt à la prochaine routine (3 par jour au plus) ».
    - Une demande en échec réactive le bouton et dit pourquoi.
    - Le changement de statut et la note (existants) sont gardés sous « Autre changement ».
  - **`data.test`.** Chacune des trois fonctions refuse une `ref` invalide et écrit `{type, ref, created_at, state:'pending'}`.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/page/screens.test.mjs extensions/dashboard/test/page/data.test.mjs`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter.**
  - Les trois fonctions suivent `requestUnvalidate` (pas de texte).
  - La garde de double clic est `inFlight` (existante).
  - La validation de l'URL LinkedIn côté page refait le même test d'hôte exact que la tâche 1.

- [ ] **Step 4 : Relancer les tests**
  Run : `node --test 'extensions/dashboard/test/page/*.test.mjs'`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): recruiter block with LinkedIn button and messages; J'ai envoyé, J'ai relancé, Préparer le dossier"`

### Task 11 : À faire (accueil)

**Files :**
- Modify : `page/js/screens/accueil.js` (réécrit) et `page/css/app.css`
- Test : `screens.test.mjs` (section Accueil)

**Interfaces :**
- Consumes :
  - tâche 3 (`posted`, `dossier`) ;
  - tâche 7 (`CapUI.ageBadge`) ;
  - tâche 8 (`CapFiche.open`) ;
  - `ctx.outlook` : les entretiens, c'est-à-dire ce que `planning.js` calculait avec `eventStart` ; le reprendre ici.

- [ ] **Step 1 : Écrire les tests qui échouent.** Écran : une ligne de salutation, puis seulement les sections non vides, dans cet ordre.
  1. **À relire** : dossiers `pret`, statut Evaluated, non validés, sans retouche en attente.
     - Tri par âge d'annonce décroissant ; âge inconnu en dernier.
     - Badges « annonce de N jours » (rouge au-delà de 21, seulement sur `basis 'publiee'`) et « prêt depuis N jours » (orange au-delà de 3).
  2. **À envoyer** : dossiers validés, par date de validation (le test existant est adapté).
  3. **Relances** : `followups_due` avec le texte et « Copier » (existant).
  4. **À confirmer** : propositions de statut (existant).
  5. **Entretiens à venir** : événements Outlook des 14 prochains jours (existant dans Planning).

  Autres tests :
  - Une ligne ouvre la fiche.
  - L'anneau, les KPI et la mini-semaine n'existent plus.
  - Une base vide donne la salutation et « Rien à faire pour l'instant ».
  - À 360 px et 430 px : aucun débordement, et des commandes d'au moins 44 px.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/dashboard/test/page/screens.test.mjs --test-name-pattern Accueil`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter.** Reprendre `toSend`, `toConfirm`, `copyFollowup` et `settleProposal` ; retirer `weekly`, `kpi` et `weekHtml`.

- [ ] **Step 4 : Lancer toute la suite**
  Run : `node --test 'extensions/dashboard/test/**/*.test.mjs' 'extensions/agents/test/**/*.test.mjs'`
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(dashboard): À faire home, oldest postings first, with age badges and upcoming interviews"`

### Task 12 : Routine fiable (lot 3) et Expert

**Files :**
- Create :
  - `extensions/agents/routine-state.mjs` (CLI : `due-employer-queries`, `mark-employer-queries`) ;
  - `extensions/agents/aging.mjs` (CLI, lecture seule).
- Modify :
  - `extensions/agents/README.md` (« Routine quotidienne », « Contrats de fichiers ») ;
  - `.claude/agents/expert-cv-lettre.md` et `.claude/agents/evaluateur.md` (en-tête `**Rémunération:**`) ;
  - `.claude/agents/eclaireur.md` (reprise d'Indeed).
- Test : `extensions/agents/test/routine-state.test.mjs`, `aging.test.mjs`, `agents-files.test.mjs`

**Interfaces :**
- Consumes : tâche 2 (`postingAge`, `postedIndex`, `pipelinePosted`).
- Produces :
  - `node extensions/agents/routine-state.mjs due-employer-queries [--today J]` → `{"due": bool, "last_run": "J"|null}`. Vaut `due: true` le lundi, ou quand la dernière date a plus de 7 jours ou est absente.
  - `mark-employer-queries [--today J]` écrit `employer_queries_last_run`.
  - `node extensions/agents/aging.mjs [--today J]` → `{"ready_over_3_days":[{num, company, days}], "postings_over_21_days":[{num, company, days}]}` : seulement les dossiers `pret` non validés d'une ligne Evaluated, sur la base `publiee`.

- [ ] **Step 1 : Écrire les tests qui échouent**
  - `routine-state` :
    - lundi → `due` ;
    - mardi avec une dernière date la veille → pas `due` ;
    - mardi avec une dernière date 8 jours avant → `due` ;
    - un fichier absent ou invalide → `due` ;
    - `mark` écrit le fichier de façon atomique.
  - `aging` : les deux listes sur une racine temporaire, sans mélange de bases.
  - `agents-files` :
    - `expert-cv-lettre.md` cite `a_short`, `letter.text`, `source_choice`, `contact`, « 3 requêtes », « jamais de page LinkedIn » et « aucun nom inventé » ;
    - `eclaireur.md` cite la nouvelle tentative d'Indeed et le mot « Échec » ;
    - `evaluateur.md` cite `**Rémunération:**`.

- [ ] **Step 2 : Lancer les tests pour les voir échouer**
  Run : `node --test extensions/agents/test/routine-state.test.mjs extensions/agents/test/aging.test.mjs extensions/agents/test/agents-files.test.mjs`
  Expected : FAIL.

- [ ] **Step 3 : Implémenter les deux CLI et réécrire les sections.**
  - **Expert** : pour chaque réponse, une version `a_short` ≤ 250. Il écrit aussi :
    - `letter.text` à chaque lettre ;
    - `source_choice` : la valeur de liste probable, « Site carrière de l'entreprise » ou « Indeed » selon la provenance de l'offre ;
    - `origin: "annonce"` pour une question relevée dans l'annonce ;
    - `contact` selon `modes/contacto.md` : recherche web seulement, 3 requêtes au plus, aucune page LinkedIn ouverte, aucun nom inventé ; sans nom trouvé, seulement `search_url` et les messages. Les deux messages, en français, suivent cette structure : le poste, une preuve tirée de `cv.md`, une proposition simple.
    - Mode `--backfill <num>` : il ajoute seulement les champs manquants, sans refaire le CV ni la lettre.
  - **README › Routine quotidienne** :
    - Indeed est retenté une fois après une pause, sinon l'étape est notée « Échec » ;
    - le passage du lundi se fait par `routine-state.mjs` ;
    - toute étape sautée est un Échec, dans la ligne finale et la notification ;
    - la notification cite la sortie d'`aging.mjs` ;
    - les relances sont dues à J+7.

- [ ] **Step 4 : Relancer les tests**
  Run : la même commande
  Expected : PASS.

- [ ] **Step 5 : Commit**
  `git commit -m "feat(agents): routine catch-up state, aging report, Expert writes the kit fields and the recruiter contact"`

### Task 13 : Mise en service (contrôleur, hors sous-agent)

Ces étapes touchent les données du candidat ou des services extérieurs. Le contrôleur les fait lui-même, dans cet ordre.

- [ ] **Step 1 : Suite complète et revue de branche.**
  Run : `node --test 'extensions/dashboard/test/**/*.test.mjs' 'extensions/agents/test/**/*.test.mjs'` puis `node test-all.mjs --quick` (si disponible).
  Expected : PASS.
  Ensuite, une revue de toute la branche par un relecteur neuf.
- [ ] **Step 2 : `form_kit` dans `career-data/config/profile.yml`**, rempli à partir des faits déjà donnés (décision 1 du spec). Le candidat relit le bloc avant la mise en service.
- [ ] **Step 3 : `career-data/modes/_custom.md` › Routine quotidienne**, aligné sur le README : rattrapage du lundi, Indeed, Échec, âge, et appel `--backfill`.
- [ ] **Step 4 : Rattrapage** : l'Expert en `--backfill` sur chaque dossier existant d'une candidature encore en cours (liste lue dans `data/dossiers.json` du candidat), un appel par dossier : le recruteur reste utile après l'envoi. Le résultat est commité dans career-data.
- [ ] **Step 5 : PR career-ops** en brouillon, puis fusion à la réponse « fusionne » du candidat.
- [ ] **Step 6 : Publier la page Cap.**
  - `list_files` d'abord, puis `publish_files` avec les fichiers de `page/`.
  - Retirer `js/charts.js`, `js/screens/analytique.js`, `planning.js`, `reglages.js` et `candidatures.js`.
  - Ensuite, la synchronisation habituelle (`export.mjs --sync-plan`) et une vérification par sous-agent.
- [ ] **Step 7 : Entrée de journal** (`journal.mjs add --who conversation`) et `fiche-entreprise.mjs --all`.
