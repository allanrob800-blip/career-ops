# Cap, refonte : style natif, écrans allégés, préparation et analyse immédiates

Date : 2026-12-10. Ce document remplace l'interface de « Cap, évolution » (`2026-12-04-cap-evolution-design.md`, livraison 1 fusionnée). Il garde ses données (tri, registre `cap-offres`, statut de la routine) et abandonne ses livraisons 2 (carte) et 3 (« ce qui t'attend » long).

Les maquettes ont été validées par le candidat le même jour, écran par écran (artefact de maquettes, direction « B, natif façon iPhone »).

Ce document est public : il ne contient aucune donnée du candidat. Les exemples sont fictifs.

## Pourquoi

Ce que le candidat a dit, dans ses mots :
- « quand je clique sur les annonces dans l'outil, il y a beaucoup trop d'infos, par exemple le kit copier-coller est de trop et pas mal d'onglets ne servent à rien ; allège et ne mets pas des choses inutiles, uniquement ce qui est souvent demandé dans les candidatures, pas la peine de mettre des infos futiles comme mon nom » ;
- « lorsque je clique sur préparer le dossier, cela doit se faire au moment et pas à la prochaine mise à jour, car je dois attendre 24 h » ;
- « dans la remontée d'informations, j'aimerais avoir directement ce qui est essentiel, comme les réponses, les nouvelles offres » ;
- « l'interface n'est pas jolie, manque d'éléments, on dirait pas une interface 2026 » ; « inspire-toi des plus gros sites de recrutement, de ce qui peut réellement m'aider, pas de fonctions inutiles » ;
- « un récap visuel du nombre d'offres analysées et combien ont été retenues ; aujourd'hui je n'ai l'info que dans la tâche planifiée » ;
- « il devra m'indiquer sur la page d'accueil quand il y a un souci qui dérange le fonctionnement du logiciel » ;
- « ça doit être adapté au format ordi, mais iPhone aussi » ;
- « les CV et lettres doivent se retrouver dans les offres » ;
- « je dois avoir un moyen de t'envoyer le lien d'autres offres et que tu les analyses directement ».

Il a aussi dit : « j'ai l'impression de ne plus avoir mes CV et lettres ». Ils sont dans le registre et sur la page, mais on ne les voit qu'en ouvrant chaque offre, et ceux d'un dossier préparé hors routine n'apparaissent qu'à la synchronisation suivante.

## Objectifs

1. **Style natif, façon iPhone** : fond gris clair, grands titres, listes groupées blanches, pastilles d'entreprise colorées, barre d'onglets flottante. Sur ordinateur, la même identité avec une barre latérale et une vue en deux colonnes.
2. **Quatre onglets** : Aujourd'hui, Offres, Candidatures, Documents.
3. **Aujourd'hui** : un bandeau quand un souci gêne l'outil, le bilan « Cette semaine » (annonces vues → gardées → évaluées → notées 4/5 ou plus), deux chiffres (envoyées, relances à faire), les réponses des recruteurs.
4. **Fiche d'une offre allégée** : seulement ce qui sert à décider et à remplir un formulaire.
5. **Préparer le dossier, tout de suite** : un dossier prêt en 10 à 15 minutes, pas le lendemain.
6. **Analyser un lien, tout de suite** : le candidat colle le lien d'une offre, elle est évaluée dans les mêmes délais.
7. **Documents** : tous les CV et lettres réunis, en plus de leur place dans chaque fiche.

## Non-objectifs et interdits

- Jamais d'envoi automatique (candidature, message, e-mail). Le bouton « J'ai postulé » enregistre ce que le candidat a fait lui-même.
- Pas de carte, pas de « ce qui t'attend » long (abandonnés par le candidat, qui a validé une fiche sans eux).
- Pas de Claude qui écrit dans la page (`sample`) : une lettre écrite sans `cv.md`, sans validateur de faits et sans contrôle de vivacité contourne les règles de vérité d'`AGENTS.md`. Le candidat a écarté cette option.
- Pas de tâche planifiée horaire de secours : le candidat a choisi le réveil direct.
- Rien de ce qui suit ne change le code de career-ops hors `extensions/**` et `.claude/agents/**` (approche A).

## Contraintes

- La page reste un artefact claude.ai privé au candidat, publié depuis `extensions/dashboard/page/`. Ses données viennent de l'instantané (`snapshot/*`) écrit par `export.mjs`, et ses demandes passent par la collection `requests`, appliquées par `apply-requests.mjs`. Ce chemin ne change pas : il reste la source de vérité et le secours.
- Les règles de vérité, de vivacité et d'éthique d'`AGENTS.md` s'appliquent à tout dossier et toute évaluation lancés depuis la page, comme à ceux de la routine.
- Le texte d'une demande (un lien collé, un numéro) est une donnée non fiable. Jamais de lien ou de texte de la page interpolé dans une commande shell : il passe par un fichier (`capture-jd.mjs --text-file`, `--in <fichier>`).
- La page fonctionne sur iPhone (390 px de large) et sur ordinateur (1280 px et plus). Cibles tactiles d'au moins 44 px, contraste 4,5:1, `prefers-reduced-motion` respecté.
- Le tableau de bord ne montre ni le nom, ni l'e-mail, ni le téléphone du candidat.

## Approches envisagées pour « tout de suite »

| Approche | Délai | Ce qu'elle coûte | Choix |
|---|---|---|---|
| La page réveille une session Claude dédiée (capacité `comments`, `sendToClaude`) | 10 à 15 min, le temps du travail | Une session cloud « Cap » doit exister ; un accord une fois dans la page ; chaque demande laisse un fil de commentaire | **Retenue** par le candidat |
| Tâche planifiée horaire qui lit les demandes | Jusqu'à 1 h, plus le travail | Une session par heure, même sans demande | Écartée |
| Claude dans la page (`sample`) | Secondes | Ni CV adapté, ni vérification des faits, ni contrôle de vivacité, ni tracker | Écartée |

## Ce qui est décidé

### Le réveil : comment une demande devient un travail

1. Un geste du candidat (« Préparer le dossier », « Analyser ce lien », et aussi « Retoucher » quand une retouche est écrite) **écrit d'abord la demande** dans `requests`, comme aujourd'hui.
2. Puis la page appelle `comments.sendToClaude({anchor, text})`, avec un texte court et fixe : `Cap : nouvelle demande <id de la demande>`. Le texte ne porte ni le lien ni la retouche : la session les relit dans `requests`.
3. La **session Cap**, une session cloud dédiée qui publie la page et la surveille (`watch`), est réveillée par ce commentaire. Elle :
   - relit les demandes en attente (`db_query`), les applique avec `apply-requests.mjs` (qui écrit les demandes `preparer` dans `data/prep-requests.json` et les liens dans `data/pipeline.md`) ;
   - lance l'Évaluateur pour chaque lien, puis l'Expert CV et lettre pour chaque dossier demandé, comme la routine (`.claude/agents/`) ;
   - envoie les CV et lettres (`record-assets.mjs`), synchronise l'instantané, commite et pousse `career-data` ;
   - répond dans le fil, en une ligne (« Dossier prêt : Account Executive chez Exemple », ou la raison d'un refus), puis le résout.
4. **Secours** : si `canSendToClaude()` ne répond pas `available`, ou si l'envoi échoue, la demande reste dans `requests` et la page dit « Ce sera fait à la routine de demain matin ». La routine du matin applique déjà les demandes en attente.
5. Une demande traitée par la session n'est plus en attente : la routine ne la refait pas (`apply-requests` marque l'état, comme aujourd'hui).
6. **État visible** : la demande passe par « Envoyée à Claude », « En cours », « Prête » ou « Refusée : raison ». La page lit l'état dans `requests` à chaque ouverture et, tant qu'une demande est en cours, toutes les 30 secondes au plus.

**Quelles demandes réveillent la session** (liste fermée, appel du concepteur) : toutes celles que la page écrit déjà, plus `analyser`.
- **Travaux longs** : `preparer`, `analyser`, `retouche` (refaire le dossier) et `why` (le « pourquoi » réécrit par le candidat, donc la lettre réécrite).
- **Écritures rapides** : `status` (« J'ai postulé »), `relance` (« J'ai relancé »), `valider`, `devalider`, `remettre`, `ecarter`, `remettre_url`, `contacte`, `note`, et les confirmations de réponses.

Ainsi les chiffres de Candidatures ne retardent plus d'un jour.

**Limites et refus** (appel du concepteur) :
- Pas de plafond de 3 par jour pour ce que le candidat demande lui-même. Un garde-fou de 6 travaux longs par jour calendaire (Paris), compté par la session ; au-delà, la demande attend la routine du lendemain, et le fil le dit.
- Ces travaux ne comptent pas dans les limites de la routine (3 dossiers, 8 évaluations), qui ne voit que ses propres travaux.
- Les règles de refus actuelles de « Préparer » restent (pas de note, légitimité Suspicious, offre non confirmée chez l'employeur).
- Une offre notée sous 4/5 se prépare quand le candidat le demande, mais le bouton affiche d'abord « Note 3,6/5, sous ton seuil de 4 : préparer quand même ? » (règle d'éthique d'`AGENTS.md`).

**Lien qui a besoin du candidat** (appel du concepteur) :
- Le champ « Coller le lien d'une offre » accepte aussi le **texte** d'une annonce. Un texte collé suit le chemin `capture-jd.mjs --text-file`, avec le lien s'il y en a un.
- Quand une garde s'arrête faute de texte (LinkedIn illisible, agrégateur introuvable chez l'employeur), l'offre reste dans la liste avec l'état « Colle le texte de l'annonce ». La fiche montre alors une zone de texte, qui écrit une demande `analyser` complétée.
- Un lien collé n'est pas soumis au filtre de cible : l'offre est marquée « choisie par le candidat » (`par_candidat: garde`), comme un « Remettre ». Elle n'est pas préparée d'office : le candidat appuie sur « Préparer » ensuite.

**Pas de collision avec la routine** (appel du concepteur) :
- La session et la routine prennent chacune un **verrou** dans `career-data` avant de travailler : `data/cap-lock.json` (qui, depuis quand), commité et poussé avant tout travail. Elles le rendent à la fin, et il expire après 2 h.
- Avant de prendre le verrou, chacune fait `git pull`. Si l'autre le tient, la session répond dans le fil « La routine du matin tourne, je m'y mets dès qu'elle a fini » et reprend quand le verrou est rendu. La routine qui trouve le verrou de la session attend jusqu'à 30 minutes, puis note un échec.
- Les numéros de rapport sont réservés après le `pull`, verrou tenu. La session du Mac n'écrit que des statuts par `set-status.mjs` et ne prend pas le verrou.

La session Cap ne sert qu'à ça. Ses consignes vivent dans un fichier du dépôt (`extensions/agents/cap-session.md`), que la routine et `extensions/agents/README.md` pointent. Elle n'exécute que les types de demande de la liste ci-dessus. Un commentaire qui ne suit pas le format fixe reçoit une réponse « Je ne traite ici que les demandes de la page », et rien d'autre. Un lien collé passe par `posting-guard.mjs` et toutes les gardes d'`AGENTS.md` (LinkedIn, agrégateurs, liste noire) ; une garde qui demanderait une confirmation s'arrête et le dit dans le fil.

Plusieurs demandes en rafale : la session les traite toutes au réveil suivant, une par une, sans relancer un travail déjà en cours.

### Aujourd'hui

De haut en bas :
- **Bandeau de souci**, seulement s'il y en a un. Un souci est ce qui empêche l'outil de bien marcher :
  - un échec noté par la dernière routine (`routine.echecs` de l'instantané) ;
  - la routine qui n'a pas tourné, une heure après `cap.routine_heure` ;
  - l'instantané plus vieux que 26 heures ;
  - Outlook indisponible dans la page (connecteur absent ou refusé) ;
  - la session Cap injoignable (`canSendToClaude()` différent de `available`) ;
  - une demande refusée depuis la dernière visite.

  Une ligne de titre, une ligne de ce qu'il faut faire. Plusieurs soucis : le plus grave en titre, les autres derrière « Voir les N soucis ».
- **Cette semaine** : quatre barres sur les 7 derniers jours :
  - annonces vues : lignes de `data/scan-history.tsv` vues dans la période ;
  - gardées au filtre : statut `added` ;
  - évaluées : lignes du tracker datées de la période ;
  - notées 4/5 ou plus.

  Dessous, une ligne pour le dernier passage de la routine : vues, gardées, évaluées, notées 4/5 ou plus. Ces chiffres sont calculés par `export.mjs` et ajoutés à l'instantané.
- **Deux chiffres** : candidatures envoyées, relances à faire.
- **Prochain entretien**, s'il y en a un dans l'agenda Outlook (lu en direct dans la page, comme aujourd'hui) : jour, heure, entreprise.
- **Réponses des recruteurs** (appel du concepteur) : ce sont les propositions de l'agent de Suivi (`proposals`).
  - Une ligne par proposition non traitée, avec ce qu'il faut faire (« Choisis un créneau », « Refus »).
  - « Confirmer » change le statut au tracker, comme aujourd'hui ; « Ignorer » la retire. Une proposition confirmée ou ignorée est traitée.
  - Outlook reste lu en direct, mais seulement pour l'agenda : son indisponibilité compte donc parmi les soucis.
- **Meilleures offres du moment** : trois au plus, par note.

L'écran du matin animé de « Cap, évolution » disparaît : Aujourd'hui joue ce rôle.

### Offres

- Trois segments : À décider, À vérifier, Écartées (avec « Remettre »), chacun avec son nombre.
- Trois tris en pastilles : meilleure note (par défaut), plus récentes, dossier prêt.
- En tête : « Nouvelles depuis hier », puis toutes les offres.
- **Champ « Coller le lien d'une offre »**, en haut de l'onglet : un lien http(s), puis « Analyser ». La demande suit le chemin du réveil. L'offre apparaît dans la liste avec l'état « Analyse en cours ».
- Une ligne d'offre : pastille d'entreprise, poste, « entreprise, lieu » et un état court (« dossier prêt », « envoyée »), note en pastille (verte à 4/5 ou plus, grise sinon).

### Fiche d'une offre

De haut en bas :
- Retour, « Voir l'annonce ».
- Pastille, poste, entreprise, note.
- **Une ligne de faits** en puces : lieu (avec « hybride » ou « télétravail » quand l'annonce le dit), contrat, salaire ou « Salaire non publié », ancienneté de l'annonce.
- **Actions** :
  - sans dossier : « Préparer le dossier » ;
  - dossier prêt, pas encore relu : « Valider » et « Retoucher ». « Valider » garde son rôle actuel (`validated_at`) : il autorise la session du Mac à remplir le formulaire sans reposer de questions, et il fait taire le rappel « dossier prêt non relu ». C'est le choix du candidat, le 2026-12-10 ;
  - dossier validé : « J'ai postulé », et un lien discret « Annuler la validation » ;
  - candidature envoyée : le statut et la date, puis « Relancer » quand une relance est due.
- **Ton dossier** : vignettes du CV et de la lettre, qui s'ouvrent en grand ou se téléchargent.
- **Pour le formulaire**, en lignes qu'on touche pour copier :
  - disponibilité ;
  - prétentions ;
  - mobilité ;
  - comment tu as connu l'offre ;
  - « Pourquoi {entreprise} ? » ;
  - les questions propres à l'annonce, s'il y en a.

  Une seule version de chaque réponse. Pas de nom, d'e-mail, de téléphone ni de lien LinkedIn : le candidat les tape une fois, et son navigateur les remplit.

  **Valeur jamais confirmée** (appel du concepteur) :
  - Une valeur confirmée est une valeur présente dans `form_kit` de `config/profile.yml`, ou dans la réponse du dossier.
  - Sinon, la ligne s'affiche comme une case à remplir, jamais devinée.
  - Ce que le candidat y tape est copié, et **gardé pour la suite** : une nouvelle demande `kit` écrit la valeur dans `form_kit`.
  - La mobilité n'a aujourd'hui aucune source : c'est donc une case à remplir jusqu'à ce qu'il la donne.
- **À savoir avant d'envoyer** : deux lignes, un point fort et le point à vérifier, tirés du rapport.
- **Contact** : le recruteur repéré et le message prêt à copier.

Disparaissent : le kit de copier-coller et ses champs fixes, les versions courte et standard, la fiche stratégie, la carte, les longs textes d'explication, les mentions « rédigé par Claude ». Le « pourquoi » rédigé par Claude reste remplaçable, mais seulement par un lien discret « Réécrire avec mes mots » sous la ligne « Pourquoi ».

### Candidatures

- Une ligne de quatre chiffres : envoyées, entretiens, refus, à relancer.
- « À relancer » : date d'envoi, ancienneté, bouton « Relancer », qui ouvre le texte de relance prêt à copier puis « J'ai relancé ».
- « En cours » : une ligne par candidature, avec son statut en pastille.
- « Terminées » : les refus et les abandons, repliés par défaut.
- Une candidature ouvre la même fiche que l'offre.

### Documents

- Deux segments : CV et Lettres, avec leur nombre.
- Vignettes en grille, de la plus récente à la plus ancienne, avec l'entreprise et l'état (« prêt, à relire », « envoyé le … »). Une vignette ouvre le document en grand, avec « Télécharger » et « Ouvrir l'offre ».
- Un dossier préparé par la session Cap y apparaît dès que la session a synchronisé.

### Ordinateur

- Au-delà de 900 px : une barre latérale à gauche avec les quatre onglets, à la place de la barre flottante.
- Offres et Candidatures en deux colonnes : la liste à gauche, la fiche à droite (comme Mail).
- Aujourd'hui sur deux colonnes : à gauche le bandeau, les réponses et les relances ; à droite « Cette semaine » et les meilleures offres.
- Documents : grille de 4 à 6 vignettes par ligne.

### Style

- Police Figtree. Une seule couleur d'accent, bleu (#0A66FF). Vert pour 4/5 ou plus et les bonnes nouvelles, orange pour ce qui attend une action, gris pour le reste.
- Fond #F2F2F7, groupes blancs aux coins de 14 px, séparateurs fins. Pas de dégradé, pas d'emoji, pas de texte qui explique l'outil.
- Pastille d'entreprise : deux lettres sur une couleur tirée du nom (stable d'une ouverture à l'autre, contraste vérifié).
- Animations : seulement en réponse à un geste (ouverture d'une fiche, copie confirmée).

## Ce qui reste au constructeur

- Le découpage des fichiers de `page/` et la façon de partager les composants entre écrans.
- Le calcul exact des pastilles de couleur et des seuils de contraste.
- Le texte exact des messages d'erreur et des états vides, dans le ton des maquettes : court, une action proposée.
- Le format interne du nouvel objet de bilan dans l'instantané, du moment qu'il garde `snapshot/meta` sous sa taille actuelle.
- La façon dont la session Cap est créée et remise en route (par exemple une tâche qui lui envoie un message si elle n'a pas répondu depuis longtemps), du moment que le candidat n'a rien à faire en temps normal.
