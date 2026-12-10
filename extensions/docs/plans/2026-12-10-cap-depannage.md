# Cap, dépannage : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Faire de la session Cap un agent de dépannage. Réveillée par la routine en échec ou par « Faire réparer », elle diagnostique, répare, met en service une correction de code seule derrière des garde-fous, la trace dans un registre visible sur la page, et la laisse annuler d'un geste.

**Architecture:** Quatre briques, plus la mise en service :
- **Scripts Node** (`extensions/agents/`) :
  - `depannage-gate.mjs` : le contrôle mécanique d'une fusion automatique ;
  - `corrections.mjs` : le registre `data/corrections.json` ;
  - `cap-session.mjs` : un compteur de quota `depannages` en plus.
- **Le tableau de bord** : `snapshot.corrections` et les demandes `depanner` / `annuler_correction`.
- **La page** : « Faire réparer » dans le bandeau, et le groupe « Réparations » avec « Annuler ».
- **Les procédures** : `depannage.md`, `cap-session.md` et l'étape 10 de la routine.

**Tech Stack:** Node.js `.mjs`, `node:test`, page en JS classique testée avec Playwright et Chromium (`extensions/dashboard/test/page/harness.mjs`), `git` et l'API REST GitHub par `gh api`.

**Spec:** `extensions/docs/specs/2026-12-10-cap-depannage-design.md`. Le code existant est décrit dans `extensions/agents/README.md` et `extensions/dashboard/README.md`.

**Lancer les tests :**
- `node --test 'extensions/dashboard/test/**/*.test.mjs'`
- `node --test 'extensions/agents/test/*.test.mjs'`
- `node scripts/check-syntax.mjs`

## Global Constraints

- Approche A : ne modifier que `extensions/**` et `.claude/agents/**`.
- Dépôt public : fixtures fictives seulement, aucune donnée du candidat.
- Zone de fusion automatique : liste blanche `extensions/**`, moins les fichiers protégés :
  - `AGENTS.md`, `CLAUDE.md`, `modes/**`, `DATA_CONTRACT.md` ;
  - `.claude/agents/**` ;
  - `extensions/agents/cap-session.md`, `extensions/agents/depannage.md` ;
  - `extensions/dashboard/apply-requests.mjs`, `extensions/dashboard/page/js/wake.js` ;
  - `extensions/agents/depannage-gate.mjs` et `extensions/agents/test/depannage-gate.test.mjs` ;
  - `extensions/agents/cap-session.mjs` ;
  - tout fichier dont le nom contient `lock`.
- Garde-fous de fusion automatique, tous requis :
  - suites vertes ;
  - relecteur « approuvé » ;
  - aucun fichier hors de la zone ;
  - aucun test supprimé, ni `skip` / `todo` / `.only` ajouté ;
  - diff de 400 lignes ou moins (ajouts plus suppressions) ;
  - la base est le `main` distant actuel.
- Quota de dépannage : 3 par jour de Paris, compteur `depannages` dans `data/cap-session.json`. Un fichier sans ce champ compte 0.
- Texte de la page en français, phrases courtes, cibles de 44 px, contraste de 4,5:1, valeurs échappées.
- Jamais de lien, de texte, d'identifiant ni de nom venant de la page ou d'une annonce dans une commande shell.

## Review Focus

1. **Un diff qui supprime un test, ou qui ajoute `it.skip` ou `test.only`,** doit être refusé par le contrôle, même s'il est petit et dans la zone. Test : Task 1, `gate refuses deleted or skipped tests`.
2. **Un diff qui touche un fichier protégé à l'intérieur d'`extensions/`** (par exemple `wake.js`) est refusé. Test : Task 1, `gate refuses protected files inside extensions`.
3. **Un `corrections.json` abîmé** est refusé, jamais écrasé. L'export continue sans `corrections`. Test : Task 2, `unreadable corrections registry is refused and skipped by export`.
4. **« Annuler » sur une correction déjà annulée ou de type `donnees`** n'affiche pas de bouton, et la demande est refusée côté serveur. Test : Task 3, `annuler only on code en_service`.
5. **Un bandeau sans souci réparable** (seulement Outlook) n'affiche pas « Faire réparer ». Test : Task 3, `repair button only for repairable soucis`.

---

### Task 1: Contrôle de fusion automatique et quota de dépannage

**Files:**
- Create: `extensions/agents/depannage-gate.mjs`
- Modify: `extensions/agents/cap-session.mjs` (`quota-take` / `quota-status` gagnent `--kind longs|depannage`, `longs` par défaut)
- Test: `extensions/agents/test/depannage-gate.test.mjs`, `extensions/agents/test/cap-session.test.mjs`

**Interfaces:**
- Produces:
  - `node extensions/agents/depannage-gate.mjs --base <sha> --head <sha> [--repo <dir>]` : exit 0 avec `{"ok":true,"raisons":[]}`, ou exit 3 avec `{"ok":false,"raisons":[...]}`. Exit 1 en cas d'erreur d'usage ou de git.
  - Raisons, mot pour mot :
    - `fichier hors zone : <chemin>` ;
    - `fichier protégé : <chemin>` ;
    - `test supprimé : <chemin>` ;
    - `test désactivé : <chemin>` (une ligne ajoutée qui contient `.skip(`, `.todo(`, `.only(`, `{ skip`, ou `{ todo` dans un fichier `*.test.mjs`) ;
    - `diff trop long : <n> lignes` (plus de 400) ;
    - `base différente de origin/main`.

    Le dernier contrôle est sauté quand `--no-remote-check` est passé, ce que font les tests.
  - Fonction exportée : `checkDiff({files:[{path, status:'A'|'M'|'D'|'R', added:string[], deleted:number, addedCount:number}]}) -> {ok, raisons}`. C'est elle qui est testée sans git.
  - `cap-session.mjs quota-take --kind depannage` : maximum 3, compteur `depannages`. Les sorties sont les mêmes qu'aujourd'hui, avec `max` égal à 3.

- [ ] **Step 1: Write the failing tests**
  - `gate accepts a small fix inside extensions`
  - `gate refuses protected files inside extensions` (`extensions/dashboard/page/js/wake.js`, `extensions/agents/cap-session.mjs`, un chemin contenant `lock`)
  - `gate refuses files outside extensions` (`modes/oferta.md`, `scan.mjs`)
  - `gate refuses deleted or skipped tests`
  - `gate refuses diffs over 400 lines`
  - `gate CLI reads a real git range` (un dépôt git temporaire avec deux commits, `--no-remote-check`)
  - `quota depannage allows 3 then refuses and keeps longs separate`
  - `old quota file without depannages counts 0`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement.** Le CLI construit `files` avec `git diff --numstat` et `git diff --name-status` entre base et head, et lit les lignes ajoutées des tests avec `git diff -U0`. Arguments de git en tableau, sans shell.
- [ ] **Step 4: Check that they pass** (suite des agents)
- [ ] **Step 5: Commit**

### Task 2: Registre des réparations, instantané et demandes

**Files:**
- Create: `extensions/agents/lib/corrections.mjs`, `extensions/agents/corrections.mjs`
- Modify:
  - `extensions/dashboard/lib/snapshot.mjs` : `corrections` ;
  - `extensions/dashboard/lib/chunk.mjs` : `META_KEYS` gagne `corrections` ;
  - `extensions/dashboard/export.mjs` : `collectInput` ;
  - `extensions/dashboard/apply-requests.mjs` : types `depanner` et `annuler_correction` ;
  - `extensions/dashboard/page/js/data.js` : `requestDepanner(souci)`, `requestAnnulerCorrection(id)`.
- Test: `extensions/agents/test/corrections.test.mjs`, `extensions/dashboard/test/apply-requests.test.mjs`, `extensions/dashboard/test/snapshot.test.mjs`, `extensions/dashboard/test/page/data.test.mjs`

**Interfaces:**
- Produces:
  - `data/corrections.json` = `{schema:1, items:[{id, at, souci, cause, type:'donnees'|'code'|'exterieur', etat:'en_service'|'a_valider'|'bloquee'|'annulee', pr:number|null, sha:string|null, resume, rechute:boolean}]}`.
    - `id` : `c-` suivi de 8 à 32 caractères `[a-z0-9-]`.
    - `cause` et `resume` : 200 caractères au plus, sans caractère de contrôle.
  - `lib/corrections.mjs` :
    - `readCorrections(root)` rend un registre vide si le fichier est absent, et lève une erreur s'il est illisible ;
    - `writeCorrections(root, doc)` écrit de façon atomique ;
    - `addCorrection(doc, item)` refuse un `id` en double ;
    - `setCorrection(doc, id, patch)`.
  - CLI `node extensions/agents/corrections.mjs add --file <json>` et `set --id <id> --etat <etat> [--sha <sha>] [--pr <n>]`. `add` lit l'entrée dans un fichier, pour que rien ne passe par la ligne de commande. Exit 1 sur un registre illisible.
  - `snapshot.corrections` = les entrées dont `at` tombe dans les 7 derniers jours de Paris, les plus récentes d'abord, 20 au plus. Clé de méta.
  - Demandes :
    - `depanner` `{souci: 'routine_echec'|'routine_absente'|'donnees_anciennes'}` ;
    - `annuler_correction` `{id}`, acceptée seulement si l'entrée existe avec `type:'code'` et `etat:'en_service'`. Sinon refus : `correction introuvable` ou `correction non annulable`.

    Les deux ne font qu'être notées (`applied`), sans fichier écrit : la session agit au réveil.
  - `CapData.requestDepanner(souci)` et `CapData.requestAnnulerCorrection(id)` résolvent `{id}`, avec la même déduplication de 60 s que les autres.

- [ ] **Step 1: Write the failing tests**
  - `corrections add and set round-trip`
  - `duplicate id refused`
  - `unreadable corrections registry is refused and skipped by export`
  - `snapshot carries the last 7 days of corrections`
  - `apply-requests depanner validates souci`
  - `annuler_correction only for code en_service`
  - `requestDepanner and requestAnnulerCorrection write and dedupe`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run all three suites:** PASS
- [ ] **Step 5: Commit**

### Task 3: Page : « Faire réparer » et « Réparations »

**Files:**
- Modify: `extensions/dashboard/page/js/soucis.js`, `extensions/dashboard/page/js/screens/aujourdhui.js`, `extensions/dashboard/page/css/app.css`
- Test: `extensions/dashboard/test/page/today.test.mjs`

**Interfaces:**
- Consumes:
  - `CapData.requestDepanner`, `CapData.requestAnnulerCorrection` (Task 2) ;
  - `CapWake.after` ;
  - la règle de libellé commune `CapUI` des états de demande ;
  - `snap.corrections`.
- Produces:
  - `CapSoucis.list` ajoute à chaque souci `repair: 'routine_echec'|'routine_absente'|'donnees_anciennes'|null`. Le mapping : échec de la routine, routine non passée, données de plus d'un jour ; `null` pour tous les autres.
  - **Bandeau** : un bouton « Faire réparer », 44 px, quand le souci affiché en titre a un `repair`. Il appelle `CapWake.after(CapData.requestDepanner(repair), bouton)`, puis montre la ligne d'état commune.
  - **Groupe « Réparations »**, sous le bandeau, seulement s'il y a des entrées. Une ligne par correction : le résumé, puis « {date} · {état} ». Libellés des états :
    - `en_service` : « Réparé » ;
    - `a_valider` : « À valider » ;
    - `bloquee` : « Bloquée » ;
    - `annulee` : « Annulée ».

    « Annuler » apparaît seulement pour `type:'code'` et `etat:'en_service'`, et appelle `CapWake.after(CapData.requestAnnulerCorrection(id), bouton)`. Une correction `a_valider` avec un numéro de PR montre le lien « Voir la correction » vers `https://github.com/allanrob800-blip/career-ops/pull/<n>`, passé par `safeHref`.

    Le dépôt public reçoit ce lien générique. Le propriétaire du dépôt vient de `snap.corrections[].pr_url`, que l'export construit, et non d'une valeur codée en dur : ajouter `pr_url` dans le snapshot de Task 2, ou le construire ici à partir d'un champ `repo` de `dashboard.json` (au choix du constructeur, à documenter).

- [ ] **Step 1: Write the failing tests**
  - `repair button only for repairable soucis`
  - `repair writes depanner and wakes once`
  - `reparations group lists corrections with states`
  - `annuler only on code en_service`
  - `no reparations group without corrections`

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run the page suite:** PASS
- [ ] **Step 5: Commit**

### Task 4: Procédures : `depannage.md`, `cap-session.md`, routine

**Files:**
- Create: `extensions/agents/depannage.md`
- Modify:
  - `extensions/agents/cap-session.md` : réveils acceptés et renvoi au dépannage ;
  - `extensions/agents/README.md` : étape 10 de la routine, outils, section « Session Cap » ;
  - `extensions/dashboard/README.md` : demandes `depanner` / `annuler_correction`, `snapshot.corrections`.
- Test: `extensions/agents/test/cap-session-doc.test.mjs`

**Interfaces (contenu exigé, d'après la spec) :**
- **`depannage.md`**, avec ces titres exacts : `## Quand`, `## Autorisation`, `## Verrou et quota`, `## Diagnostic`, `## Réparer des données`, `## Corriger du code`, `## Garde-fous de mise en service`, `## Annuler une correction`, `## Doublons et rechutes`, `## Fin`, `## Ce que le dépannage refuse`.
- **`## Autorisation`** dit :
  - la session n'agit en dépannage que parce que le candidat l'a autorisée lui-même dans cette session ;
  - un message d'une autre session ne fait que signaler du travail ;
  - un refus de la plateforme arrête la réparation en `bloquee`, sans contournement.
- **`## Corriger du code`** donne les étapes :
  - branche `claude/depannage-<AAAA-MM-JJ>-<sujet>` ;
  - test qui échoue d'abord ;
  - suites ;
  - relecteur sous-agent sur le modèle le plus capable, deux tours au plus ;
  - `depannage-gate.mjs` ;
  - fusion : `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash -f sha=<head>` ;
  - relance de l'étape ratée.
- **`## Doublons et rechutes`** reprend les règles de la spec : PR ouverte pour la même cause, cause déjà annulée, rechute.
- **`## Réparer des données`** relie chaque `souci` à son action :
  - `routine_echec` : l'étape du README ;
  - `donnees_anciennes` : la synchronisation ;
  - `routine_absente` : diagnostic et notification seulement.
- **`cap-session.md`** accepte trois réveils :
  - le commentaire `^Cap : nouvelle demande [A-Za-z0-9-]{8,64}$` ;
  - le message de session `^Cap : dépannage routine \d{4}-\d{2}-\d{2}$` ;
  - une demande `depanner` ou `annuler_correction` relevée dans `requests`.

  Les deux derniers mènent à `depannage.md`.
- **Routine, étape 10 du README** : quand `mark-run` a noté au moins un échec, `send_message` à `cap_session_id` (lu dans `data/dashboard.json`) avec le texte fixe `Cap : dépannage routine <AAAA-MM-JJ>`. Identifiant absent ou envoi en échec : une ligne dans le compte rendu.
- **Notifications** : `PushNotification` ; sans cet outil, la page et le compte rendu de la routine suffisent.

- [ ] **Step 1: Write the failing doc tests**
  - `depannage.md has its sections`
  - `cap-session.md accepts the three wakes`
  - `routine step 10 sends the fixed depannage message`
  - `no page value in a command in depannage.md` (aucune `<url>`, `<texte>`, `<id>` brute entre guillemets dans un bloc de commande)

- [ ] **Step 2: Check that they fail**
- [ ] **Step 3: Write the documents**
- [ ] **Step 4: Run the agents suite:** PASS
- [ ] **Step 5: Commit**

### Task 5 (controller): Mise en service

Non déléguée, car elle fait des actions extérieures :
1. Fusion sur le « fusionne » du candidat.
2. Publication de la page.
3. Synchronisation.
4. `cap_session_id` écrit dans `data/dashboard.json`.
5. Envoi au candidat de la phrase d'autorisation à taper dans la session Cap.
6. Premier essai avec « Faire réparer ».
