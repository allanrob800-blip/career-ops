# Cap : tableau de bord de recherche d'emploi

Cap est une page (artefact claude.ai) qui montre les données de career-ops sur téléphone et sur ordinateur, en quatre onglets : Aujourd'hui, Offres, Candidatures et Documents (voir « Écrans »). Elle lit une base de l'artefact que Claude remplit au début de chaque session career-ops, et elle lit Outlook en direct, en lecture seule, par le connecteur Microsoft 365 (les réponses des recruteurs et les entretiens à venir).

La page n'écrit jamais dans le tracker. Un changement de statut ou une note saisis sur la page deviennent une **demande** (`requests/<id>`), que Claude applique à la session suivante par `set-status.mjs`, le seul chemin d'écriture du tracker.

- `export.mjs` : lit les données de career-ops et prépare l'instantané (`snapshot/*`). Lecture seule, n'écrit rien sur le disque.
- `apply-requests.mjs` : applique les demandes de la page par `set-status.mjs` et prépare les écritures de résultat.
- `page/` : la page publiée (HTML, CSS, scripts classiques).
- `test/` : les tests, sur des données fictives (`test/fixtures/root`).

Le slug de l'artefact n'est pas dans ce dépôt : il est dans la couche utilisateur, `{DATA_ROOT}/data/dashboard.json` (`{"slug": "…", "cv_assets": {…}}`, voir « CV des candidatures »).

## Écrans

Quatre onglets (`#aujourdhui`, `#offres`, `#candidatures`, `#documents` ; les anciens liens `#accueil`, `#suivi` et `#messages` mènent à Aujourd'hui ou à Candidatures) : barre d'onglets en bas sur téléphone, barre latérale à partir de 900 px.

- **Aujourd'hui** : le bandeau des soucis, « Cette semaine » (si le bilan est dans l'instantané), deux chiffres (candidatures envoyées, relances à faire), le prochain entretien (Outlook), les réponses des recruteurs à confirmer et les meilleures offres.
- **Offres** : le champ pour coller le lien d'une offre à analyser, puis les segments À décider, À vérifier et Écartées.
- **Candidatures** : quatre chiffres, les relances à faire, les candidatures en cours et les terminées.
- **Documents** : les CV et les lettres préparés, en grille, avec une visionneuse (Télécharger, Ouvrir l'offre).
- **La fiche** : le volet d'une offre, ouvert depuis n'importe quel onglet (décision, dossier, kit de formulaire, recruteur, suivi, « Mettre à jour » le statut d'une candidature envoyée : entretien, refus, offre, abandon).
- **Le réveil** : après chaque demande écrite dans `requests`, la page réveille la session Cap par un commentaire (capacité `comments`, voir « Capacités déclarées »). Sans réveil possible, la page dit « Ce sera fait à la routine de demain matin ».

## Synchronisation (au début de chaque session)

Claude fait les deux étapes dans cet ordre. Un seul `db_write` à la fois, et 2 secondes d'attente après chaque appel.

### 1. Appliquer les demandes de la page

1. Lire les demandes en attente :
   `db_query {slug, collection: "requests", where: [{field: "state", op: "==", value: "pending"}], orderBy: "created_at", limit: 1000}`
2. Enregistrer la réponse telle quelle (résumé, balise et une ligne JSON par document) dans un fichier temporaire, hors du dépôt.
3. Lancer :
   `node extensions/dashboard/apply-requests.mjs --in <fichier>`
   Le script prend les demandes dont `state` vaut exactement `"pending"`, dans l'ordre de `created_at` puis de l'id. Une demande de statut porte `from_status`, le statut que la page voyait : le script le passe à `set-status.mjs --expect-status`, qui refuse si la ligne a changé depuis. La date de l'événement (`--on`) est le jour de `created_at` à Paris.
   Seize types de demande :
   - `status` et `note` passent par `set-status.mjs`, seul à écrire dans le tracker ;
   - `why` (réponse à « Pourquoi cette entreprise ? ») et `retouche` (correction demandée sur un dossier) n'écrivent que dans `{DATA_ROOT}/data/dossiers.json`, jamais dans le tracker. Forme : `{type, ref, text, created_at, state: "pending"}`, où `ref` est le n° du tracker. `why` remplit `letter.why` (et `letter.why_at` = `created_at`) ; `retouche` ajoute `{text, at, done_at: null}` aux retouches et repasse le dossier en `a_refaire`. Le texte est refusé s'il est vide, dépasse 500 caractères ou contient un caractère de contrôle (retour à la ligne compris) ; les espaces multiples sont réduits à un. Une candidature sans dossier donne le refus `no dossier for this application`.
   - `valider` (« Valider pour envoi ») et `devalider` (« Annuler la validation ») n'écrivent eux aussi que dans `data/dossiers.json`. Forme : `{type, ref, created_at, state: "pending"}`, sans texte ; `valider` porte en plus `prepared_at`, celui du dossier affiché sur la page. `valider` met `validated_at` = `created_at`, seulement sur un dossier `pret` (sinon le refus `dossier not ready`) dont `prepared_at` est encore celui-là (sinon le refus `dossier changed since you looked at it`) ; un dossier déjà validé garde sa première date. `devalider` remet `validated_at` à `null`. « postule » traite ensuite uniquement les dossiers validés, sans question (`extensions/agents/README.md` › « postule »).
   - `contacte` (« J'ai contacté ») écrit `contact.contacted_at` = `created_at` dans `data/dossiers.json` ; une seconde demande garde la première date. Refus `no contact for this dossier` sans contact, `no dossier for this application` sans dossier.
   - `preparer` (« Préparer le dossier ») écrit `{requested_at}` dans `data/prep-requests.json` (une seconde demande garde la première date) ; `select-for-prep.mjs` prépare alors la ligne en premier, hors du seuil de note mais sous le plafond du jour. Refusée si la ligne n'est pas `Evaluated`, si un dossier est déjà `pret` ou `a_verifier`, ou si la routine l'écarterait de toute façon (pas de note, pas de rapport, légitimité Suspicious, verdict de tri `ecarte` ou `a_verifier`, annonce non confirmée chez l'employeur). Champ facultatif `force_unconfirmed` (la page l'envoie pour une offre `unconfirmed`) : seul le booléen `true` compte, toute autre valeur est ignorée. Il ne lève que le refus « annonce non confirmée chez l'employeur » (une annonce vue seulement sur un agrégateur) et s'enregistre avec la demande, lié à l'annonce : `{requested_at, force_unconfirmed: true, force_url_key}`, où `force_url_key` est la clé d'annonce (`postingKey` de `url-key.mjs`) de l'URL de la ligne, celle du rapport d'abord, sinon celle du tracker (sur une demande déjà enregistrée, les deux champs sont mis à jour et la première date reste). `select-for-prep.mjs` n'en tient compte que tant que l'URL actuelle de la ligne a la même clé : une clé absente ou différente (une autre offre sous le même n°) laisse la ligne écartée comme non confirmée. Toutes les autres raisons refusent encore. Sans lui, une telle annonce est refusée par « annonce non confirmée chez l'employeur : recharge la page, puis réessaie » (une page à jour montre l'offre comme non confirmée et envoie le champ). La routine ne prépare jamais d'elle-même une annonce non confirmée.
   - `relance` (« J'ai relancé ») ajoute une ligne à `data/follow-ups.md` (une seule par ligne du tracker et par jour de Paris), seulement pour une ligne envoyée (`Applied`, `Responded`, `Assessment`, `Interview`, sinon le refus `not sent yet`). Un `follow-ups.md` illisible refuse les demandes `relance` du passage ; les autres s'appliquent.
   - `remettre` (« Remettre ») et `ecarter` (« Écarter ») écrivent `par_candidat = {verdict: "garde" | "ecarte", at: created_at}` dans `data/cap-offres.json`, jamais dans le tracker. Forme : `{type, ref, created_at, state: "pending"}`. Refusées si la ligne n'est pas `Evaluated` (`only an evaluated offer can be sorted`) ou introuvable (`row not found`). Entre deux demandes, la plus récente par `created_at` l'emporte, même dans un seul passage ; une demande plus ancienne que le choix déjà enregistré est appliquée sans le modifier. Le choix du candidat résiste ensuite à un nouveau tri.
   - `remettre_url` (offre mise de côté au triage, remise par son URL) n'a pas de `ref` : `{type, url, created_at, state: "pending"}`. L'URL est en `https:`, 500 caractères au plus, sans caractère de contrôle, espace ni `|` (sinon refus de validation). Elle doit figurer dans `data/discard.log` (sinon `not in discard log`) et ne pas être déjà au tracker (une ligne dont l'URL, celle de la ligne ou de son rapport, a la même clé d'annonce) ni en attente dans `data/pipeline.md`, lignes `- [ ]` ou `- [!]` (sinon `already in pipeline`). Elle ajoute `- [ ] {url} | {company} | {role}` après la dernière ligne `- [ ]` de la section en attente (« Pending », « En attente », « Pendientes »… : les titres de `lib/pipeline-sections.mjs` ; à la fin de cette section si elle n'en a aucune) ; sans section en attente, juste avant la section des traitées ; sans aucune des deux, à la fin du fichier ; `company` et `role` viennent de `data/scan-history.tsv`, nettoyés (une ligne, ni `|` ni caractère de contrôle, 120 caractères au plus) ; sans eux la ligne est `- [ ] {url}`. Deux demandes identiques dans un passage : la première est appliquée, la seconde refusée (`already in pipeline`), la ligne apparaît une fois.
   - `analyser` (« Analyser cette offre » : un lien collé, et le texte de l'annonce s'il y en a un) n'a pas de `ref` : `{type, url, text?, created_at, state: "pending"}`. L'URL suit la règle de `remettre_url` ; le texte, facultatif, fait de 1 à 20 000 caractères, retours à la ligne et tabulations permis, sans autre caractère de contrôle. Elle ajoute `{url, text, requested_at, state: "en_attente", num: null, raison: null}` à `{DATA_ROOT}/data/cap-analyses.json`, sous l'id de la demande. Refusée si l'URL est déjà au tracker (`already in tracker`) ou déjà demandée et pas encore traitée (`already requested`) ; un élément `texte_requis` demandé de nouveau avec un texte repasse `en_attente` avec ce texte. La session Cap fait l'analyse (`extensions/agents/cap-session.md` › « Analyser un lien »), sinon la routine du lendemain.
   - `kit` (une réponse du kit de formulaire tapée dans la page) : `{type, key, value, created_at, state: "pending"}`, `key` parmi `notice`, `salary_sentence`, `mobility`, `value` sur une ligne, 300 caractères au plus. Elle écrit `values[key]` dans `{DATA_ROOT}/data/form-kit.json` (`{schema: 1, values: {…}}`) ; la plus récente l'emporte.
   - `depanner` (« Faire réparer », bandeau des soucis) : `{type, souci, created_at, state: "pending"}`, `souci` parmi `routine_echec`, `routine_absente`, `donnees_anciennes`. Notée `applied` et rangée dans la file `data/depannage-a-faire.json` (une entrée par demande, 20 au plus ; file pleine : refusée `file de dépannage pleine`) ; la session Cap la traite à son prochain réveil, même quand c'est la routine qui l'a appliquée (`extensions/agents/depannage.md`).
   - `annuler_correction` (« Annuler », groupe « Réparations ») : `{type, id, created_at, state: "pending"}`, `id` au format `c-` puis 8 à 32 de `[a-z0-9-]`. Refusée si la correction n'existe pas dans `data/corrections.json`, n'est pas `en_service`, n'est pas de type `code` ou n'a pas de `sha`. Rangée dans la même file : la session fait le `git revert` par une demande de fusion (`depannage.md` › « Annuler une correction »).
   Toutes les demandes `why`, `retouche`, `valider`, `devalider` et `contacte` d'un passage modifient le même registre, écrit une seule fois à la fin ; `preparer`, `relance`, `remettre` / `ecarter` (`data/cap-offres.json`), `remettre_url` (`data/pipeline.md`), `analyser` (`data/cap-analyses.json`) et `kit` (`data/form-kit.json`) ont de même leur fichier, écrit une fois, atomiquement, et jamais en `--dry-run`. Chaque passage (hors `--dry-run`) retire aussi le contact recruteur des dossiers dont la ligne est `Rejected`, `Discarded` ou `SKIP`.
4. Il affiche `{"ops": […], "batches": [[…], …], "results": […]}`. Envoyer chaque élément de `batches` dans un `db_write {slug, ops: <batch>}`, dans l'ordre, en attendant 2 secondes entre deux appels. Chaque op est un `merge` des seuls champs de résultat (`state`, `reason`, `applied_at`, `from_status_seen`) avec `ifVersion` : le corps de la demande reste intact, et la page affiche le refus sur la ligne.
5. Si un `db_write` est refusé pour une version (la demande a changé entre-temps), relire avec `db_query` et recommencer cette étape ; une demande déjà appliquée est idempotente côté tracker.

`--dry-run` vérifie sans rien écrire : les demandes valables sortent en `would_apply`, sans ops.

### 2. Envoyer l'instantané

1. Lire les documents actuels : `db_list {slug, collection: "snapshot", limit: 1000}` (suivre `nextCursor` s'il n'est pas vide et mettre toutes les pages dans le fichier). Enregistrer la réponse telle quelle dans un fichier temporaire ; pour une toute première synchronisation, un fichier vide.
2. Lancer :
   `node extensions/dashboard/export.mjs --sync-plan --current <fichier>`
3. Il affiche `{"batches": [[…], …]}`. Envoyer chaque lot dans un `db_write`, **dans l'ordre**, en attendant 2 secondes entre deux appels :
   - d'abord les nouvelles parties (`set` de documents neufs : leurs ids portent la génération, `snapshot/apps-g20261127T161200000Z-0`) ;
   - puis un lot qui bascule `snapshot/meta` (`set` avec `ifVersion`) et supprime les anciennes parties (`delete` avec `ifVersion`) ;
   - les suppressions en trop éventuelles suivent, après la bascule.
   Chaque partie vise environ 16 Ko et chaque appel d'écriture de nouvelles parties reste sous cette taille (une candidature plus grosse a sa partie à elle, jusqu'à 60 Ko) : un agent recopie chaque lot dans l'appel, et un très gros appel échoue.

Outre le tracker et ses fichiers voisins, `export.mjs` lit sous la racine des données `data/dossiers.json` (le dossier de chaque candidature préparée, avec sa fiche stratégie `output/…-strategie.json`, lue seulement si elle est un fichier de la racine des données), `data/proposals.json` (statuts proposés par l'agent Suivi, partie `snapshot/proposals-…`) et `data/relances.json` (texte de relance, champ `text` de `followups_due`). Un fichier absent ne donne rien ; un fichier illisible est signalé sur la sortie d'erreur et ignoré, sans bloquer l'instantané. Pour Cap, il lit aussi `data/cap-offres.json`, `data/discard.log` et `data/routine-state.json` (voir « Contenu de l'instantané ») : absents ou illisibles, ils ne donnent rien, sans avertissement (leurs lecteurs ignorent ce qui est invalide). Si les textes de relance font dépasser `snapshot/meta` la taille d'un document, les plus longs sont retirés de l'instantané, avec un avertissement, jusqu'à ce qu'il tienne : la relance reste listée, sans texte à copier.

Si la synchronisation s'arrête en route, la génération précédente reste entière dans la base, et la page continue de l'afficher. Si la base ne contient qu'une `snapshot/meta` dont les parties manquent, la page l'indique (« Synchronisation incomplète — les données seront rétablies à la prochaine session ») : refaire l'étape 2.

`node extensions/dashboard/export.mjs` sans option affiche `{"docs": […]}` ; `--summary` donne la taille de chaque document.

## Contenu de l'instantané (champs ajoutés)

- `snapshot/meta.kit` : `[{key, label, value}]`, les informations que la candidate retape dans les formulaires, lues **uniquement** dans `config/profile.yml` (jamais dans `cv.md`) : `first_name`, `last_name`, `email`, `phone`, `phone_intl` (numéro français à 10 chiffres seulement), `city`, `linkedin`, `driving_licence`, une entrée `language` par langue, `years_experience`, `notice`, `consent_data`, `consent_offers`, `salary_digits`, `salary_sentence`. Un champ absent n'apparaît pas ; un profil illisible donne `[]`. Chaque valeur tient sur une ligne, 300 caractères au plus.
- `apps[i]` : `posted` (`{on, basis: 'publiee'|'vue', days}` ou `null` : date de publication de `scan-history.tsv` ou de `pipeline.md`, sinon date de la ligne du tracker), `ats` (famille d'ATS déduite de l'hôte de l'URL), `via` (cellule Via du tracker, 200 caractères au plus), `location` (cellule Location du tracker si elle existe, sinon la colonne `location` de `scan-history.tsv`, sur une ligne, 120 caractères au plus), `salary` (en-tête facultatif `**Rémunération:**` du rapport, 200 caractères au plus), `prep_requested_at` (`data/prep-requests.json`) et `unconfirmed` (`true` pour une ligne `Evaluated` dont l'URL est une annonce d'agrégateur, `isAggregatorUrl` de `url-key.mjs`, le test de `select-for-prep.mjs` ; sinon `false`). Une offre `unconfirmed` sans dossier montre dans la fiche, au-dessus de « Préparer le dossier », la note « Annonce vue seulement sur un site d'annonces, pas sur le site de l'employeur : elle est peut-être déjà pourvue. ». Le bouton écrit en un geste une demande `preparer` avec `force_unconfirmed: true`, sans autre question ; sous 4/5, seule la question habituelle sur la note est posée, et sa confirmation envoie aussi le champ.
- `apps[i]` (Cap, lus dans `data/cap-offres.json`, `readCapOffres`) : `first_seen_at` et `commune` (`tri.commune`), `null` sans item ; `tri` = `{verdict, raison, par_candidat, at}`, le verdict **effectif** (`par_candidat.verdict` s'il existe, sinon `tri.verdict`), seulement pour une ligne `Evaluated` qui en a un, sinon `null`. `par_candidat` est un booléen ; quand il vaut `true`, `raison` est `null` et `at` est la date du choix du candidat (sinon `tri.at`).
- `apps[i].offre_fermee` : `true` seulement pour une ligne `Discarded` dont la note du tracker contient « offre fermée » (sans tenir compte de la casse ni des accents), sinon `false` ; la page en tire « Offre fermée » ou « Refusée par toi ». La note elle-même n'est pas exportée.
- **Doublons** (`lib/cap-view.mjs` › `mergeDoublons`) : des lignes liées explicitement (la note contient `doublon de #N` ou `republication de #N`, ou `doublon_de` dans `cap-offres.json`, dans un sens ou dans l'autre, chaînes et cycles compris) ne donnent qu'une carte. La carte gardée est celle du statut le plus avancé (`Hired > Offer > Interview > Assessment > Responded > Applied > Speculative > Evaluated > Rejected > Discarded > SKIP`), à égalité le plus petit n° ; elle garde ses champs et porte `sources: [{num, url}]` (elle d'abord, puis les lignes absorbées par n°), qui disparaissent de `apps`. Une carte qui n'a rien absorbé n'a pas de `sources`. Seul un lien explicite fusionne : deux lignes qui partagent seulement un n° (défaut du tracker, traité par `verify-pipeline` / `dedup-tracker`) restent toutes les deux ; un n° porté par plusieurs lignes désigne la première d'entre elles, comme cible d'un lien et pour son item de `cap-offres.json`. La note elle-même n'est pas exportée.
- **Archivage** (`archive`) : `apps` ne contient plus les lignes `Discarded`, `SKIP` ou `Rejected` dont le dernier changement de statut (`status-log.tsv`, sinon la date de la ligne) a plus de 30 jours (jours de Paris), ni les `Evaluated` au verdict effectif `ecarte` depuis plus de 30 jours (`tri.at`). Elles restent au tracker ; la frise (`timeline`), les statistiques (`stats`) et les entreprises suivies (`companies`, pour reconnaître leurs e-mails) comptent toujours toutes les lignes. En revanche, une proposition de statut (`proposals`) d'une ligne absorbée passe à la carte gardée (`ref`, `company` et `from_status` de celle-ci ; retirée si la carte a déjà le statut proposé), et celle d'une ligne archivée est retirée ; `followups_due` ne garde que les lignes qui ont leur propre carte (ni absorbées, ni archivées).
- `ecartees_triage` (partie `snapshot/ecartees_triage-…`, comme `proposals`) : `[{url, company, role, raison, at}]`, les offres écartées au triage, lues dans `data/discard.log` (`{ISO}\t{url}\t{raison}`). Seules les lignes des 30 derniers jours, en `https:`, dont l'URL n'est ni au tracker (toutes ses lignes, archivées comprises) ni en « Pending » dans `pipeline.md` (comparaison par `postingKey`) ; une ligne par URL, la plus récente. `company` et `role` viennent de `scan-history.tsv` (colonnes `company` et `title`), sinon l'hôte de l'URL et `null`. Au plus 50, les plus récentes d'abord, chaque texte sur une ligne et 120 caractères au plus. Une ligne abîmée (sans tabulation, date invalide, autre schéma que `https:`) est ignorée, jamais fatale.
- `snapshot.corrections` : les réparations des 7 derniers jours de Paris (`data/corrections.json`, `readCorrections`), les plus récentes d'abord, 20 au plus, sans diff : `{id, at, souci, cause, type, etat, resume, rechute, pr_url, …}`. `pr_url` est le lien de la demande de fusion, `null` sans `pr` ou sans `repo` valide dans `data/dashboard.json`. Un registre illisible est signalé et laissé hors de l'instantané. Si `snapshot/meta` dépasse sa limite, après les textes des relances, les réparations les plus anciennes en sortent d'abord, puis le résumé et la cause de celle qui reste sont raccourcis, avec un avertissement (`lib/fit-meta.mjs`). La page en fait le groupe « Réparations » de Aujourd'hui ; dans le bandeau, un souci réparable qui a une réparation `en_service` du même `souci`, plus récente que la routine (ou l'instantané) qui l'a signalé, se lit « Réparé, vérifié à la prochaine routine », sans « Faire réparer ».
- `snapshot/meta.routine` : `{at, echecs, heure}`. `at` et `echecs` (`[{etape, cause}]`, 10 au plus, 120 caractères chacun) viennent de `last_run` dans `data/routine-state.json` (`readRunStatus`) ; sans passage enregistré, `{at: null, echecs: []}`. `heure` est `cap.routine_heure` de `config/profile.yml` si elle est au format `HH:MM` (00:00 à 23:59, chaîne), sinon `"07:00"`.
- `apps[i].dossier` : `answers[].a_short`, `answers[].origin`, `letter_text`, `source_choice` et `contact` (validé par `validateContact`, `null` s'il est invalide ou si la ligne est Rejected, Discarded ou SKIP). Bornes dures, avec un « … » final : `a_short` 600, `letter_text` 6000, `contact.note` 600, `contact.message` 1500, `source_choice` 120, `contact.name` et `contact.title` 120. Les URL du contact (`profile_url`, `search_url`, `source_url`) tiennent en 500 caractères : une URL plus longue devient `null`, jamais coupée (une URL coupée serait un mauvais lien).

### Bloc `form_kit` de `config/profile.yml`

```yaml
form_kit:
  driving_licence: "Permis B"
  languages:
    - { name: "Allemand", level: "Courant (C1)" }
  notice: "1 mois"            # absent : « {cover_letter.notice_period_days} jours »
  consents: { data_processing: "Oui", job_offers_email: "Non" }
  salary_digits: "42000"
  salary_sentence: "…"
```

`export.mjs` lit aussi `data/prep-requests.json` (`{schema: 1, items: {"<n° tracker>": {requested_at, force_unconfirmed?, force_url_key?}}}`, `force_unconfirmed` gardé seulement s'il est booléen, `force_url_key` seulement si c'est une chaîne non vide) ; absent ou invalide, il ne donne aucune demande.

## CV des candidatures

Chaque candidature peut montrer son CV adapté : la fiche de la candidature (ouverte depuis une ligne d'Offres, de Candidatures ou d'Aujourd'hui, ou par `CapApp.openApp(num)`) a un bouton « Voir le CV », et le CV de la fiche se voit aussi dans l'onglet Documents. Le CV s'affiche dans la fiche elle-même, page par page, en images (« ← Retour » ou Échap revient à la fiche).

Pourquoi des images et pas le PDF : le cadre où claude.ai affiche la page refuse d'ouvrir un lien vers la page elle-même dans un nouvel onglet (« Impossible d'ouvrir ce lien ici. »), refuse les téléchargements lancés par la page, `<object>`, `<embed>` et `window.open`. Il accepte en revanche l'adresse `/_blob/<id>` d'un fichier de l'artefact (un *asset*) comme source d'une image. Le PDF n'est donc ni ouvrable ni téléchargeable depuis le tableau de bord ; la fiche le dit, et c'est Claude qui le fournit dans la session.

Quand Claude a envoyé un nouveau CV adapté pour une candidature :

1. Rendre chaque page du PDF en PNG (A4 à 150 dpi, 1240 × 1754 px) : `pdftoppm -r 150 -png output/<fichier>.pdf <dossier temporaire>/cv` (donne `cv-1.png`, `cv-2.png`, …).
2. Envoyer chaque PNG à l'artefact avec l'outil `upload_asset` (slug de `data/dashboard.json`), dans l'ordre des pages. Envoyer aussi le PDF reste possible (son id va dans `asset_id`), mais la page ne le relie plus. La page elle-même n'appelle jamais `claude.use("assets")` : seule la déclaration `assets: {}` (voir « Capacités déclarées ») est nécessaire, pour l'outil d'envoi.
3. Noter le résultat dans `{DATA_ROOT}/data/dashboard.json`, sous `cv_assets["<n° du tracker>"]` :
   `{"asset_id": "<id du PDF, facultatif>", "file": "output/<fichier>.pdf", "sha256": "<empreinte sha256 du PDF>", "pages": ["<id page 1>", "<id page 2>"]}`
   (`file` est relatif à la racine des données ; `sha256sum output/<fichier>.pdf` donne l'empreinte ; `pages` dans l'ordre).
4. Refaire l'étape 2 de la synchronisation (« Envoyer l'instantané »).

`export.mjs` ne garde que les ids de 8 à 128 caractères `[A-Za-z0-9_-]` (6 pages au plus) et en fait `cv_pages` (`["/_blob/<id>", …]`) ; la page vérifie de nouveau que chaque adresse est exactement `/_blob/<id>` avant d'en faire une image. Une page qui ne se charge pas est remplacée par « Page indisponible. Elle sera rétablie à la prochaine synchronisation. » Si le fichier `file` existe et que son empreinte actuelle diffère de `sha256` (le CV a été refait sans être renvoyé ; les images, tirées de l'ancien PDF, sont alors périmées aussi), la fiche et la vue du CV l'indiquent : « Ce CV a été modifié depuis son envoi sur le tableau de bord. » Refaire alors les étapes 1 à 4. Un `data/dashboard.json` absent ou illisible ne bloque rien : aucune candidature n'a de CV.

## Publier la page

Depuis les fichiers, avec `publish_files` : chaque fichier de `extensions/dashboard/page/` avec pour `as` son chemin sous `page/` (`index.html`, `css/app.css`, `js/data.js`, `js/screens/aujourdhui.js`, …). Les fichiers publiés, dans l'ordre des scripts d'`index.html` : `index.html`, `css/app.css`, `js/data.js`, `js/wake.js`, `js/match.js`, `js/ui.js`, `js/soucis.js`, `js/screens/aujourdhui.js`, `js/screens/offres.js`, `js/screens/fiche.js`, `js/screens/candidatures.js`, `js/screens/documents.js`, `js/outlook.js`, `js/app.js`. Un fichier nouveau va dans la liste à publier et dans la liste des scripts d'`index.html`.

La page est publiée par la **session Cap** (`extensions/agents/cap-session.md`), ou surveillée par elle (`watch` sur le slug) : c'est ce qui la réveille quand la page lui envoie un commentaire.

- Première publication : titre « Cap », icône « chart », sans slug. Enregistrer le slug obtenu dans `{DATA_ROOT}/data/dashboard.json`.
- Republication : `get_artifact` pour la version en ligne, `list_files` pour garder les mêmes chemins, puis `publish_files` avec `slug`, `base_version` et les fichiers modifiés (mode `patch` par défaut ; `mode: "replace"` pour retirer un fichier disparu).

## Capacités déclarées

Avec `read_declaration` puis `declare_capabilities` (la déclaration est complète : ce qui n'y figure pas n'est plus déclaré) :

```json
{"db":{"rules":[{"path":"snapshot","read":"owner","write":"owner"},{"path":"requests","read":"owner","write":"owner"},{"path":"handled","read":"owner","write":"owner"},{"path":"settings","read":"owner","write":"owner"}]},
 "mcp":{"servers":[{"server":"Microsoft 365","tools":["outlook_email_search","outlook_calendar_search"]}]},
 "assets":{},
 "downloads":true,
 "comments":{}}
```

`downloads: true` sert aux boutons de téléchargement de l'espace CV (« Télécharger le CV (PDF) », « Télécharger la lettre (PDF) ») ; sans lui, la page les masque. La page existante gagne cette capacité : déclarer d'abord, puis publier le code qui l'utilise.

`comments: {}` sert au réveil de la session Cap : après chaque demande écrite dans `requests`, la page appelle `comments.sendToClaude({anchor, text})` avec le texte fixe `Cap : nouvelle demande <id de la demande>`, sans lien ni texte de la demande. La session relit la demande dans `requests` et répond dans le fil (`extensions/agents/cap-session.md`). Si `canSendToClaude()` ne répond pas `available`, ou si l'envoi échoue, la demande attend la routine du lendemain. Déclarer `comments` d'abord, puis publier le code qui l'utilise.

`assets: {}` est là pour l'outil `upload_asset`, qui envoie les pages des CV (voir « CV des candidatures ») ; la page n'utilise pas cette capacité, elle affiche seulement des images `/_blob/<id>`.

Pas de `desktop` (inutilisé) ni de `user` (la page ne l'appelle pas). La page n'utilise que les deux outils de recherche Outlook : elle n'envoie, ne déplace et ne supprime aucun e-mail.

## Variables d'environnement

- En session normale, aucune : les deux scripts trouvent la racine des données comme le reste de career-ops (`path-resolver.mjs` : `CAREER_OPS_ROOT` ou `CAREER_OPS_DATA_DIR`, le marqueur `.career-ops-data`, sinon la racine par défaut ; `CAREER_OPS_TRACKER` et `CAREER_OPS_PROFILE` s'ils sont définis).
- `apply-requests.mjs` lance lui-même `set-status.mjs` avec `TZ=Europe/Paris`, pour que sa vérification « date dans le futur » compte en jours de Paris : rien à régler.
- `CAREER_OPS_TRUST_PROXY_EGRESS` n'est utile à aucun des deux scripts : ils ne font aucun appel réseau.
- Tests seulement : `CAREER_OPS_ROOT` pointe vers `extensions/dashboard/test/fixtures/root` (ou une copie temporaire). Ne jamais lancer `export.mjs` ou `apply-requests.mjs` d'essai sur les vraies données.

## Tests

`node --test 'extensions/dashboard/test/**/*.test.mjs'` (Playwright et Chromium pour les tests de page).
