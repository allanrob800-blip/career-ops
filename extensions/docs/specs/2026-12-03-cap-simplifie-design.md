# Cap simplifié : une fiche par offre, un kit de copier-coller, le recruteur (lots 2 et 3)

Date : 2026-12-03. Suite de l'audit fonctionnel du même jour. Lot 1 (règles de lettres, calibrage de la note, cabinets autorisés) : fait dans les fichiers du candidat, hors de ce document.

## Pourquoi

L'audit a montré que le frein n'est pas la recherche mais l'envoi : beaucoup d'offres au-dessus du seuil, peu d'envois. Le candidat postule le plus souvent à la main, sur des sites différents. Aujourd'hui :
- une offre apparaît dans « Offres », mais son CV, sa lettre et son bouton « Valider » sont dans « Candidatures », qui liste aussi des offres jamais envoyées ;
- les réponses du formulaire ne sont pas prêtes à copier (pas de version courte, pas de compteur de caractères, pas de texte brut de la lettre) ;
- aucun contact avec le recruteur, alors que c'est le levier le mieux démontré ;
- des onglets peu utiles à quelqu'un qui postule à la main (Analytique, Planning, Réglages, vue en colonnes).

Ce qui compte pour le candidat, dans ses mots : « simple, explicite et minimaliste, pas d'onglet inutile, adapté à l'inscription à la main, donc doit assister ».

## Objectifs

1. Une **fiche unique par offre**, qui contient tout ce qu'il faut pour décider, postuler à la main et suivre.
2. Un **kit de copier-coller** fidèle aux formulaires français (Teamtailor, SmartRecruiters, Workday, Welcome to the Jungle, Lever…).
3. Le **recruteur** trouvé sans toucher à LinkedIn, avec un bouton et deux messages prêts.
4. **Trois onglets** : À faire, Offres, Messages.
5. Fiabilité de la routine (lot 3) : rien de sauté en silence, rien qui vieillit sans alerte.

## Non-objectifs et interdits

- Jamais d'envoi automatique (candidature, message LinkedIn, e-mail). Le candidat clique.
- L'outil n'ouvre jamais une page LinkedIn et n'achète aucune donnée (courtiers type Apollo, Kaspr) : RGPD, conditions LinkedIn.
- Pas de nouvel outil hors de Cap et du Mac ; pas de réécriture de Cap à neuf (option C écartée).
- Aucun fichier système de career-ops modifié (approche A : `extensions/**`, `.claude/agents/**`).

## Approches considérées

- **A (retenue par le candidat)** : refonte en lots. Lot 1 sans code, lot 2 Cap simplifié, lot 3 fiabilité.
- B : ajouter des boutons dans les onglets existants. Écartée : l'outil reste aussi compliqué.
- C : reconstruire une application à neuf. Écartée : on perd ce qui est testé.

## Lot 2 : Cap simplifié

### Navigation

Trois onglets, dans cet ordre :

1. **À faire** (accueil) : ce qui attend une action du candidat, le plus urgent d'abord.
   - Dossiers prêts à relire, triés par ancienneté de l'annonce, avec un badge d'âge (« annonce de 28 jours », « prêt depuis 4 jours ») ; orange au-delà de 3 jours prêt, rouge au-delà de 21 jours d'annonce.
   - Dossiers validés à envoyer.
   - Relances dues (texte prêt).
   - Réponses à traiter et propositions de statut.
   - Entretiens à venir (ce que montrait Planning).
2. **Offres** : toutes les offres du tracker en une seule liste, avec des filtres par puces : *À décider* (évaluées, sans dossier), *Prêtes* (dossier prêt), *Envoyées* (Applied et suite), *Closes* (Rejected, Discarded, SKIP). Tri par note ou par date. Chaque ligne : entreprise, poste, note, badge d'état du dossier, âge de l'annonce. Un clic ouvre la fiche.
3. **Messages** : inchangé (e-mails Outlook regroupés par entreprise).

Disparaissent : Analytique, Planning (son contenu utile passe dans À faire), Réglages (l'objectif hebdomadaire et la couleur gardent leur valeur par défaut), la vue en colonnes et l'onglet Candidatures (fondu dans Offres). La palette de commandes reste.

### La fiche d'une offre

Une seule vue, dans cet ordre, chaque bloc repliable :

1. **En-tête** : entreprise (ou « ? via cabinet »), poste, lieu, note avec une ligne « pourquoi cette note » (les deux forces et les deux écarts du rapport), salaire publié, âge de l'annonce, liens « Voir l'offre » et « Rapport ».
2. **Décision** : « Valider pour envoi », « Demander une retouche », « Refuser l'offre » (existants).
3. **Documents** : CV (aperçu, télécharger), lettre (aperçu, télécharger, **texte brut à copier** avec le nombre de mots et de caractères), la réponse « Pourquoi » (et son remplacement, existant).
4. **Kit de copier-coller** :
   - *Identique pour toutes les offres* (venant de `config/profile.yml` et `cv.md`) : prénom, nom, e-mail, téléphone avec et sans +33, ville, LinkedIn, permis, langues et niveaux, années d'expérience, disponibilité/préavis, consentements par défaut (RGPD oui, offres par e-mail non).
   - *Propre à l'offre* : chaque réponse type en **version courte (≤ 250 caractères)** et **standard (≤ 500)**, avec compteur ; prétention en **chiffres seuls** (par exemple `42000`) et en phrase ; « Comment avez-vous connu ce poste ? » avec la valeur de liste probable ; questions spécifiques relevées dans l'annonce.
   - Un bouton « Copier » par champ ; le texte copié est du **texte brut** (aucun Markdown, paragraphes simples).
   - Une ligne d'alerte selon l'ATS reconnu par l'URL : « Workday / SmartRecruiters remplissent votre parcours depuis le CV : relisez chaque champ » ; « Ne cliquez pas sur Envoyer avant d'avoir relu ».
5. **Recruteur** (si trouvé) : nom, fonction, source et date ; bouton « Ouvrir le profil » (URL `linkedin.com/in/…` trouvée par recherche web) ou, à défaut, « Chercher sur LinkedIn » (URL de recherche `linkedin.com/search/results/people/?keywords=…` construite à partir de l'entreprise, « recrutement » et la ville). Deux messages à copier : note d'invitation **≤ 200 caractères** (compteur) et message après acceptation **≤ 500 caractères**. Bouton « J'ai contacté » (date).
6. **Suivi** : statut et historique ; bouton « J'ai envoyé » (demande `status` → Applied, avec la date) ; relance prête à J+7 ; « J'ai relancé ».

### Données nouvelles

Dans `data/dossiers.json`, champs facultatifs (contrat `extensions/agents/lib/dossiers.mjs`) :
- `answers[].a_short` : version ≤ 250 caractères de chaque réponse type.
- `letter.text` : texte brut de la lettre (celui du payload, sans mise en page).
- `contact` : `{ name, title, profile_url | null, search_url, source_url, found_at, note, message, contacted_at | null }`. Purgé (remis à `null`) quand la ligne passe en Rejected, Discarded ou SKIP.

Dans l'instantané (`extensions/dashboard/lib/snapshot.mjs`) : ces champs, l'âge de l'annonce (date de publication du rapport ou de `scan-history.tsv`), l'ATS déduit de l'URL, et un bloc `kit` commun (champs fixes) lu depuis `config/profile.yml` et `cv.md`. La page est privée (propriétaire seul) ; ces données y sont déjà en partie (téléphone dans le CV).

Nouvelles demandes de la page (`apply-requests.mjs`) : `contacte` (date de contact du recruteur, dans le dossier) ; « J'ai envoyé » réutilise `status` → Applied.

### Agents

- **Expert CV et lettre** : écrit `a_short` pour chaque réponse, `letter.text`, et, à la préparation d'un dossier, cherche le recruteur selon le mode `contacto` (recherche web seulement, 3 requêtes au plus, jamais de page LinkedIn ouverte, aucun nom inventé) ; écrit `contact` avec les deux messages en français (structure : poste auquel il a postulé, une preuve de `cv.md`, une proposition simple). Sans nom trouvé : `contact` avec seulement `search_url` et les messages.
- Rattrapage des 6 dossiers existants : un passage de l'Expert pour ajouter ces champs, sans refaire CV ni lettre.

## Lot 3 : fiabilité

- **Indeed** : si le connecteur échoue (erreur, limite de débit), une nouvelle tentative après une pause ; sinon l'étape est notée **Échec** dans le journal et la notification.
- **Rattrapage du lundi** : si les requêtes par employeur n'ont pas tourné le lundi, la routine suivante les fait.
- **Étape sautée = Échec** : la ligne finale et la notification listent toute étape non faite, avec sa raison.
- **Âge des dossiers** : la notification quotidienne cite les dossiers prêts depuis plus de 3 jours et les annonces de plus de 21 jours.
- **Relances** : texte prêt à J+7 après l'envoi (agent Suivi, `data/relances.json`), affiché dans À faire.

## Ce qui reste au constructeur

- Le découpage exact des tâches, l'ordre des écrans, les noms internes.
- Le style visuel : celui de Cap aujourd'hui (palette, typographie), sans nouveauté.
- Les tests : chaque nouveau champ et chaque écran ont leurs tests (comme aujourd'hui : `extensions/agents/test`, `extensions/dashboard/test`), et un test de page par onglet.
- Publication : republier la page Cap et synchroniser après la fusion.

## Décisions après relecture (2026-12-03)

Questions soulevées par une relecture indépendante, tranchées ici (« choix » = décision du concepteur, à vérifier par le candidat).

1. **Champs fixes du kit (choix).** Un bloc `form_kit` est ajouté à `config/profile.yml` (couche utilisateur), rempli **une fois** à partir de faits déjà donnés par le candidat : permis (`cv.md`), langues et niveaux de formulaire (`modes/_profile.md` › « Langues dans un formulaire »), préavis (`cover_letter.notice_period_days`), consentements par défaut (`modes/_custom.md` › « Remplissage sans blocage » : traitement des données oui, offres par e-mail non), prétention en chiffres (de `modes/_profile.md`). Le candidat relit ce bloc avant la mise en service. Un champ absent n'apparaît pas dans le kit : rien n'est deviné.
2. **Champs propres à l'offre (choix).** Nouveaux champs facultatifs du dossier : `source_choice` (valeur de liste probable pour « Comment avez-vous connu ce poste ? ») et, sur une réponse, `origin: "annonce"` pour une question relevée dans l'annonce. La prétention vient du bloc `form_kit` (même pour toutes les offres). La page n'extrait rien de la prose.
3. **Champ `message` existant (choix).** Gardé : c'est le « message au recruteur » des formulaires (SmartRecruiters, Teamtailor). Il s'affiche dans le kit. `contact.note` et `contact.message` sont les messages LinkedIn, à part.
4. **Âge de l'annonce (choix).** Sources, dans l'ordre : `posted_at` de `scan-history.tsv` pour l'URL du tracker, du rapport ou de la ligne d'origine de `pipeline.md` (comparaison par la clé d'URL de `url-key.mjs`) ; sinon le `posted:` de la ligne `pipeline.md` ; sinon la date d'évaluation du rapport, affichée « vue le … » (pas d'alerte rouge sur cette base). Inconnu : pas de badge.
5. **Offres sans dossier (choix du candidat, 2026-12-03 : « Oui, dans le plafond »).** La fiche d'une offre évaluée sans dossier propose « Préparer le dossier » : nouveau type de demande `preparer`, appliqué par `apply-requests.mjs` (marque `prep_requested_at` sur la ligne, dans un petit registre `data/prep-requests.json`) ; `select-for-prep.mjs` place ces offres **en tête** des candidats, quelle que soit leur note (hors `Suspicious` et agrégateur non confirmé), toujours dans le plafond de 3 dossiers par jour. Sinon, les actions sont « Refuser » et « J'ai envoyé ». Les offres de `pipeline.md` non encore évaluées restent visibles sous une puce « À évaluer », cachée quand elle est vide. `Speculative` va dans « Envoyées » ; un dossier `a_verifier` ou `a_refaire` reste dans « Prêtes », avec son badge.
6. **Lot 3 (choix).** Les règles de la routine sont modifiées là où elles vivent : `extensions/agents/README.md` et `modes/_custom.md` du candidat (couche utilisateur, modifiée avec son accord, comme au lot 1). Le passage des requêtes du lundi est noté dans un petit fichier d'état `data/routine-state.json` (`{ "employer_queries_last_run": "AAAA-MM-JJ" }`) : la routine les fait si la dernière date a plus de 7 jours.
7. **« J'ai relancé » (choix).** Nouveau type de demande `relance`, appliqué par `apply-requests.mjs` : une ligne ajoutée au tableau de `data/follow-ups.md`, au format que lit `followup-cadence.mjs`, ce qui recalcule la relance suivante.
8. **Accueil « À faire » (choix).** Seulement les listes d'actions et une ligne de salutation. L'anneau d'objectif, les 4 indicateurs et la mini-semaine disparaissent. Les préférences déjà enregistrées (couleur, animations réduites) restent appliquées, sans écran pour les changer.
9. **Longueurs (choix).** Ce sont des repères d'affichage (compteur orange au-delà), pas des règles de `validateDossier` : aucun dossier existant n'est masqué. Le rattrapage ne réécrit que ce qui manque.
