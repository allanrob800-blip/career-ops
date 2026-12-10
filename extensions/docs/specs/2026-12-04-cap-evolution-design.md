# Cap, évolution : tri du matin, tableau de bord, carte, « ce qui t'attend », suivi

Date : 2026-12-04. Suite de « Cap simplifié » (`2026-12-03-cap-simplifie-design.md`, fusionné). Maquette validée par le candidat le même jour (artefact de maquette, données fictives, style inspiré d'Apple).

Ce document est public : il ne contient aucune donnée du candidat. Ses choix de ciblage (familles de postes, ville de référence, rayon, région de terrain) vivent dans sa couche utilisateur, `config/profile.yml`, et les tests utilisent des données fictives.

## Pourquoi

Ce que le candidat a dit, dans ses mots :
- « à chaque fois que je me connecte, la première fois de la journée, une animation d'un tri de toutes les nouvelles offres, qui me montre toujours à partir de ce qu'il y a de nouveau depuis la dernière connexion » ;
- « aujourd'hui même des offres non intéressantes restent sur l'outil » ;
- « j'aimais la première page tableau de bord avec les offres intéressantes, les candidatures, les refus ; je n'ai pas le visuel rapide des réponses », ni « le nom d'un recruteur de l'entreprise » ;
- « dans le rapport, un rapide résumé de ce qui m'attend dans l'entreprise, pas un simple résumé de l'offre » ;
- « l'onglet Messages est inutile, je préférerais un onglet Suivi complet » ;
- une carte qui montre « précisément où est le poste », pour chaque offre et candidature ;
- « dans un style Apple » ;
- « pas d'onglet ou d'endroit vide sans informations, tu t'efforceras de trouver ; pas d'infos inutiles ».

## Objectifs

1. **Écran du matin** : à la première ouverture du jour, une animation qui montre ce qui est nouveau depuis la dernière visite (nouvelles offres triées par note, réponses reçues, offres écartées avec leur raison).
2. **Tri** : seules les offres dans la cible restent visibles. Les autres vont dans « Écartées », avec leur raison, et se remettent d'un geste. Les cas douteux vont dans « À vérifier », jamais dans « Écartées ».
3. **Tableau de bord** (Accueil) : offres intéressantes, candidatures, réponses, refus, d'un coup d'œil.
4. **Suivi** : remplace Messages. Une ligne par candidature envoyée, avec tout ce qui s'y rapporte.
5. **Carte** : le lieu de travail précis de chaque offre et candidature.
6. **« Ce qui t'attend chez … »** : 5 à 7 lignes sourcées sur l'entreprise, dans le rapport et dans la fiche.
7. **Recruteur** : un nom trouvé par recherche web, ou saisi par le candidat.
8. **Fiabilité** (choisie par le candidat, points 1 à 8) : heure de mise à jour et alerte si la routine n'a pas tourné, dernière visite partagée entre appareils, case « À vérifier », lieu « ville seulement » signalé, offres expirées retirées, doublons fusionnés, recherche « ce qui t'attend » réservée aux bonnes offres, écartées archivées après 30 jours.

## Règle transversale : rien de vide, rien d'inutile

- Un bloc, une puce ou un onglet sans donnée **n'apparaît pas**. Jamais de « aucune information », « rien à afficher » ou zone grise.
- Avant de renoncer à une donnée, la routine essaie **toutes** les sources prévues pour elle (listées plus bas, par donnée). Le compte rendu de la routine note ce qui reste introuvable.
- Une action reste visible même sans donnée quand elle est utile (« Chercher sur LinkedIn », « Lancer la recherche ») : c'est un bouton, pas une zone vide.
- Rien n'est affiché qui ne serve pas une décision ou une action : pas de compteur décoratif, pas de doublon d'une même information sur un même écran.

## Non-objectifs et interdits

- Jamais d'envoi automatique (candidature, message, e-mail). Pas d'e-mail ni de SMS au candidat.
- Jamais de page LinkedIn ouverte par l'outil, aucune connexion avec le compte du candidat, aucun courtier de données payant.
- Outlook en lecture seule, comme aujourd'hui.
- Aucun détail personnel du candidat dans une requête externe (recherche web, géocodage) : seulement des noms d'entreprises, des intitulés de poste, des adresses d'employeurs et des noms de communes.
- Pas de nouvel outil hors de Cap ; pas de seconde page.
- Aucun fichier système de career-ops modifié : seulement `extensions/**` et `.claude/agents/**` (approche A).
- Le tri ne change jamais le tracker. « Écartée » est un état d'affichage de Cap, réversible. Seule une offre **fermée** change de statut (`Discarded`, note « offre fermée »), comme aujourd'hui.

## Approches considérées

- **1 (retenue par le candidat)** : faire évoluer le Cap actuel. La routine du matin fait le travail (tri, lieux, recherches, doublons, expirées) et l'écrit dans la couche utilisateur ; `export.mjs` le met dans l'instantané ; la page l'affiche et garde la dernière visite dans sa base. On réutilise la synchronisation, les demandes et les tests existants ; les règles de tri restent à un seul endroit.
- 2 : un nouveau Cap à côté de l'ancien. Écartée : deux pages à tenir à jour, beaucoup de travail refait, rien dans la maquette ne l'exige.
- 3 : le tri dans la page. Écartée : la page ne peut pas aller sur internet (CSP), donc ni adresses ni recherches, et les règles vivraient à deux endroits.

**Ordre de livraison (choisi par le candidat)**, chaque livraison utilisable seule :
1. Tri, écran du matin, heure de mise à jour, dernière visite partagée, Accueil, Offres, Suivi, style ; doublons, expirées, archivage à 30 jours.
2. Carte et adresses précises.
3. « Ce qui t'attend », recruteur, rattrapage des offres déjà présentes.

## Navigation

Trois onglets, barre en bas, dans cet ordre : **Accueil**, **Offres**, **Suivi**. Messages disparaît. La palette de commandes reste. Un onglet sans aucune donnée est caché (exemple : Suivi tant qu'aucune candidature n'est envoyée).

## 1. Écran du matin

- **Quand** : à l'ouverture de la page, si la dernière visite enregistrée date d'un jour de Paris antérieur à aujourd'hui **et** qu'il y a du nouveau depuis. Sinon, la page ouvre directement l'Accueil.
- **Contenu, dans cet ordre** (chaque groupe caché s'il est vide) :
  1. salutation et « depuis ta visite de {jour, heure} » ;
  2. nouvelles offres gardées, triées par note décroissante, badge « Nouvelle », apparition une par une ;
  3. réponses reçues (propositions de statut du Suivi, e-mails classés) ;
  4. nouvelles offres « À vérifier » (avec la question à trancher) ;
  5. nouvelles écartées, qui glissent hors de l'écran, chacune avec sa raison en une ligne ;
  6. bouton « Voir mon tableau de bord ».
- **Nouveau depuis la dernière visite** : une offre est nouvelle si sa date de première apparition (`first_seen_at`, posée par la routine) est postérieure à la dernière visite. Une réponse est nouvelle si sa date de proposition l'est.
- **Dernière visite** : enregistrée dans la base de la page (un document `settings/visite`, `{at}`), pas dans le navigateur, pour que téléphone et ordinateur soient d'accord. Elle est mise à jour quand le candidat quitte l'écran du matin (bouton ou onglet), pas à l'ouverture : s'il ferme la page en pleine animation, il la reverra.
- **Mouvement réduit** : si le système demande moins d'animations (`prefers-reduced-motion`) ou si la préférence existante de Cap le dit, l'écran s'affiche d'un coup, sans glissement. Un bouton « Revoir » rejoue l'animation.

## 2. Tri des offres

### Règle

Une offre est **gardée** si les deux conditions sont vraies :
- **famille** : le poste appartient à l'une des familles de postes listées dans le profil du candidat ;
- **lieu** : le lieu de travail est à moins du rayon du profil autour de la ville de référence, **ou** le poste est un poste de terrain dont le secteur couvre la région acceptée par le profil.

Elle est **écartée** si l'une des deux est clairement fausse, avec une raison courte (« Hors zone : Ville-Lointaine, 105 km », « Autre métier : support technique »). Elle est **à vérifier** si une condition ne peut pas être tranchée (lieu inconnu, poste hybride entre deux familles, terrain sans secteur clair), avec la question en une ligne.

La note ne cache jamais une offre : elle ne sert qu'à ordonner.

### Où vivent les règles

Dans `config/profile.yml` du candidat, un bloc nouveau (forme indicative ; les valeurs réelles sont celles du candidat) :

```yaml
cap_tri:
  familles:
    - nom: "Famille A"
      intitules: ["Intitulé 1", "Intitulé 2"]
  autres_metiers_exemples: ["support", "travaux"]
  reference: { ville: "Villeville", lat: 47.5, lon: -0.5 }
  rayon_km: 30
  terrain: { region: "Région X", accepte: true }
```

Les mêmes règles sont recopiées, en prose, dans `modes/_brief.md` du candidat, pour que l'Éclaireur les applique dès le triage : une offre clairement hors cible n'est même pas évaluée.

### Qui décide quoi

- **L'Évaluateur** (et l'Éclaireur au triage) lit l'annonce et écrit, pour chaque offre : la famille (`A`, `B`… ou `autre`, avec le métier), la commune du lieu de travail, et `terrain_region` (vrai, faux ou inconnu). C'est un jugement de lecture.
- **Un script déterministe** (`extensions/dashboard/lib/tri.mjs`) calcule le verdict à partir de ces champs, des coordonnées de la commune et de `cap_tri`. Il est testé sur des données fictives.
- **Coordonnées des communes** : par le géocodeur public de la Géoplateforme IGN (`data.geopf.fr`, recherche de type commune), avec un cache dans la couche utilisateur pour ne jamais redemander une commune connue. Cet hôte n'est pas permis aujourd'hui : l'accès sera demandé au candidat **dès la livraison 1** (et non à la 2 comme annoncé), car la règle des 30 km en a besoin. Sans accès, une offre dont la commune n'est pas déjà en cache va dans « À vérifier ».

> Note du 2026-12-05 : l'API Adresse (`api-adresse.data.gouv.fr`) est fermée ; le géocodage passe par la Géoplateforme (`https://data.geopf.fr/geocodage/search`, mêmes réponses GeoJSON, 50 appels/IP/seconde).

### Remettre et écarter à la main

- « Remettre » (page) : nouvelle demande `remettre`. L'offre redevient gardée et le reste : le tri ne la réécarte jamais (verdict « choisi par toi »).
- Une offre écartée au triage par l'Éclaireur (jamais évaluée, dans `data/discard.log`) peut aussi être remise : la demande ajoute son URL en « Pending » dans `data/pipeline.md`, et elle sera évaluée au prochain passage.
- « Refuser » reste le geste existant (statut `Discarded`).

### Rattrapage

Un passage unique applique le tri aux offres déjà au tracker en `Evaluated`, à partir de leurs rapports archivés (sans relire les annonces).

## 3. Accueil (tableau de bord)

Dans cet ordre, chaque bloc caché s'il est vide :
1. **Grand titre et fraîcheur** : « Mis à jour aujourd'hui à 7 h 12 ». Bannière orange si la dernière mise à jour n'est pas d'aujourd'hui après l'heure prévue de la routine plus une marge, ou si la dernière routine a noté un échec (« La routine de ce matin a échoué : {étape}, {cause} »).
2. **Quatre chiffres** : À décider (gardées sans dossier envoyé), Envoyées, Réponses (statuts `Responded`, `Assessment`, `Interview`, `Offer`), Refus (`Rejected`). Chaque chiffre ouvre la liste correspondante.
3. **Barre des réponses** : les candidatures envoyées réparties en sans réponse, en cours (réponse, test, entretien), refus, offre, avec la légende.
4. **Aujourd'hui** : les actions dues, comme l'ancien « À faire » (dossiers prêts à relire, dossiers validés à envoyer, relances dues, statuts à confirmer, entretiens à venir, offres « À vérifier »).
5. **Les plus intéressantes** : les 3 meilleures offres gardées non envoyées.
6. **Mini-carte** (livraison 2) : les points des offres gardées et des candidatures ; un toucher ouvre l'onglet Offres en mode carte.

## 4. Offres

- Commande segmentée **Liste / Carte** (Carte à la livraison 2).
- **Liste** : les offres gardées, triées par note ; puces de filtre existantes (À décider, Prêtes, Envoyées), chacune cachée si vide ; puis « À vérifier ({n}) » et « Écartées ({n}) », repliées, qui se déplient.
- **Écartées** : raison en une ligne et bouton « Remettre ». Une écartée de plus de 30 jours n'est plus exportée (elle reste au tracker ou dans `discard.log`).
- **Doublons** : une même offre vue plusieurs fois (même employeur ou marque du même groupe, intitulé équivalent, URL différente) donne **une seule** carte, avec ses sources. Le tracker n'est pas modifié ; la fusion est faite à l'export, et l'Évaluateur continue de marquer `doublon de #NNN`.
- **Expirées** : la routine revérifie chaque offre gardée, encore `Evaluated`, vue depuis plus de 10 jours (`check-liveness.mjs`, puis les règles d'`AGENTS.md` › « Offer Verification ») ; une offre fermée passe en `Discarded` avec la note « offre fermée » et apparaît dans Écartées (« Offre fermée le … »). Un résultat incertain ne change rien.

### Fiche d'une offre

La fiche actuelle, avec en plus, après l'en-tête :
- **Lieu de travail** : adresse (ou commune avec la mention « ville seulement »), distance, lien « Voir dans Google Maps » (URL de recherche Google Maps sur l'adresse de l'employeur).
- **Ce qui t'attend chez {entreprise}** (livraison 3), voir § 6.
- **Recruteur** (livraison 3), voir § 7.

## 5. Suivi

Remplace Messages. Une carte par candidature envoyée (`Applied` et suivants, `Speculative` compris), la plus récente d'abord, avec : entreprise, poste, date d'envoi et jours écoulés, statut (badge), recruteur, **dernières nouvelles** (les derniers e-mails de l'entreprise lus en direct dans Outlook, comme le faisait Messages, et les propositions de statut), **prochaine relance** (date, texte à copier, « J'ai relancé »), date d'entretien si connue. Filtres : En attente, Entretien, Refus (chacun caché s'il est vide). Un toucher ouvre la fiche.

## 6. « Ce qui t'attend chez … » (livraison 3)

- **Contenu** : 5 à 7 lignes, une par sujet trouvé : équipe et manager, quotidien du poste, taille et culture, avis publics de salariés, un point de vigilance. Chaque ligne a sa source (lien). **Aucune ligne sans source**, aucune ligne inventée. Ce n'est pas un résumé de l'annonce : une ligne qui ne fait que redire l'annonce ne compte pas.
- **Sources à essayer, dans cet ordre**, avant de renoncer à un sujet : l'annonce archivée (seulement pour l'équipe et le manager), le site de l'entreprise (pages carrières, équipe, actualités), les résultats de recherche web sur les avis (Indeed Entreprises, Glassdoor : titres et extraits des résultats, sans connexion), la presse locale et économique, le registre public des entreprises (effectif, création).
- **Quand** : automatiquement pour les offres gardées notées **3,5 ou plus**, au plus 5 par routine, les plus récentes d'abord ; à la demande pour les autres (bouton « Lancer la recherche » dans la fiche, nouvelle demande `rechercher`, traitée à la routine suivante, hors plafond).
- **Où** : une section `## Ce qui t'attend chez {entreprise}` ajoutée au rapport (couche utilisateur), et les mêmes lignes dans l'instantané. Chaque ligne fait 200 caractères au plus.
- **Rattrapage** : les offres déjà présentes, au même rythme, après celles du jour.

## 7. Recruteur (livraison 3)

- **Recherche** (choix du candidat « A ») : recherche web seulement, d'après les titres et extraits des résultats ; l'outil n'ouvre jamais une page LinkedIn. Sources, dans l'ordre : un nom cité dans l'annonce, la page carrières ou équipe de l'entreprise, puis 3 requêtes web au plus (entreprise + recrutement / talent acquisition / RH + ville). Aucun nom inventé.
- **Affichage** : nom, fonction, source, date, badge « à vérifier ». Sans nom trouvé : le bouton « Chercher sur LinkedIn » (URL de recherche, ouverte par le candidat) et le champ de saisie.
- **Saisie** (choix « C ») : un champ « Nom du recruteur » dans la fiche, nouvelle demande `recruteur` (texte, mêmes règles que `why` : 120 caractères au plus, une ligne). Le nom saisi est marqué « choisi par toi » et l'emporte sur la recherche, qui ne l'écrase jamais.
- **Priorité d'affichage** : saisi par le candidat, puis contact du dossier (`dossiers.json` › `contact`), puis recherche web. Le contact est purgé quand la ligne passe en `Rejected`, `Discarded` ou `SKIP`, comme aujourd'hui.
- La règle « nom de recruteur : recherche web et saisie du candidat ; jamais ouvrir LinkedIn » est ajoutée à `modes/_custom.md` du candidat.

## 8. Carte (livraison 2)

- **Dessinée dans la page** (SVG), sans tuiles de carte (la page ne peut pas charger d'images d'autres sites) : la ville de référence, sa rocade, le cercle du rayon, quelques communes repères, un point par offre gardée et par candidature, coloré selon l'état (à décider, prête, envoyée, réponse, refus), avec une légende.
- **Point plein** : adresse précise. **Point creux** : commune seulement, avec la mention « ville seulement » dans la fiche.
- Un toucher sur un point ouvre la fiche. Les points trop proches se décalent légèrement pour rester touchables (44 px).
- **Adresse précise, sources dans l'ordre** : l'annonce archivée, puis la page publique « nous trouver » / contact de l'employeur. Une annonce de cabinet ne donne que la commune. Géocodage par l'API Adresse, avec cache ; aucune autre donnée envoyée.
- Les communes repères et le tracé de la rocade sont calculés une fois, à partir du profil, et gardés dans la couche utilisateur.

## Données nouvelles (indicatif ; noms finaux au constructeur)

- `data/cap-offres.json` (couche utilisateur), par n° du tracker : `first_seen_at`, `tri` (`famille`, `commune`, `terrain_region`, `verdict`, `raison`, `par_candidat_at`), `lieu` (`adresse`, `commune`, `lat`, `lon`, `precision: "adresse" | "commune"`, `source_url`), `attend` (`[{sujet, texte, source_url}]`, `at`), `recruteur` (`{name, title, source_url, found_at}` et `saisi: {name, at}`).
- `data/geocache.json` : commune ou adresse → coordonnées.
- Pour les écartées au triage : lecture de `data/discard.log` (date, entreprise, poste, raison, URL).
- `snapshot/meta` : `routine` (`{at, echecs: [{etape, cause}]}`, depuis la dernière entrée de journal de la routine) en plus de `generation`.
- Nouvelles demandes de la page : `remettre`, `rechercher`, `recruteur`. Nouveau document de la page : `settings/visite`.
- Taille : les parties de l'instantané restent autour de 16 Ko, comme aujourd'hui.

## Routine

Étapes ajoutées à la routine quotidienne (`extensions/agents/README.md`), sans changer les plafonds existants :
- après l'Évaluateur : tri des nouvelles offres et des remises en cause (`remettre`) ;
- revérification des offres de plus de 10 jours (expirées) ;
- livraison 2 : lieux précis des nouvelles offres ;
- livraison 3 : « ce qui t'attend » (5 par passage) et recruteur des offres gardées ;
- chaque étape non faite est un Échec, nommé dans le journal, la notification et la bannière de Cap.

## Style

Inspiré de la sobriété d'Apple, sans copier d'élément propre à Apple (icônes, polices sous licence, captures) : police système (`-apple-system`, `system-ui`, puis une police libre), fond gris très clair, cartes blanches arrondies, grands titres, barre d'onglets translucide floutée, commande segmentée, couleurs d'état sobres. Cibles tactiles de 44 px au moins, contraste 4,5:1 au moins. Sur ordinateur, la même mise en page centrée dans une colonne lisible. La préférence de couleur et la préférence d'animations existantes restent appliquées.

## Ce qui reste au constructeur

- Le découpage en tâches, les noms internes, la forme exacte des fichiers.
- Les tests : chaque règle de tri, chaque nouveau champ de l'instantané et chaque nouvelle demande ont leurs tests sur données fictives ; un test de page par écran (matin, Accueil, Offres, Suivi), y compris « bloc caché quand vide ».
- La déclaration de la base de la page (`settings/visite`), la republication de Cap et la synchronisation après chaque fusion.
- La demande d'accès à l'API Adresse, au candidat, au moment de la livraison 1.

## Décisions après relecture (2026-12-04)

Questions soulevées par une relecture indépendante, tranchées ici (« choix » = décision du concepteur, à vérifier par le candidat).

1. **Offres peu adaptées au triage (choix du candidat, 2026-12-04 : « Écartées, avec raison »).** Le triage de l'Éclaireur garde ses motifs actuels (`FAIL` et `MARGINAL` : expérience exigée, adéquation faible…) en plus de la famille et du lieu. Ces offres ne sont pas évaluées ; elles apparaissent dans « Écartées » avec leur raison et se remettent (la remise les renvoie en « Pending » pour évaluation). « La note ne cache jamais une offre » vaut pour les offres évaluées : une fois au tracker, seuls la famille et le lieu écartent.
2. **Écartées et À vérifier hors de la routine (choix).** `select-for-prep.mjs`, `aging.mjs`, la notification et « Préparer le dossier » ignorent les offres écartées et à vérifier. Une offre remise ou tranchée « garder » y revient.
3. **Lignes déjà closes (choix).** `Discarded` et `SKIP` apparaissent dans « Écartées » avec la raison « refusée par toi » ou « offre fermée », **sans** bouton « Remettre » (les rouvrir changerait le tracker ; le candidat garde la palette et la session pour cela). `Rejected` n'apparaît que dans Suivi (filtre Refus). Les trois suivent la règle des 30 jours.
4. **Fraîcheur et échecs (choix).** La routine écrit, juste avant la synchronisation de l'instantané (étape 8), `data/routine-state.json` › `last_run: {at, echecs: [{etape, cause}]}`. « Mis à jour à … » affiche ce `last_run.at`, pas l'heure de génération (une synchronisation faite en conversation ne masque pas une routine ratée). L'heure prévue de la routine est un champ de `config/profile.yml` (`cap.routine_heure`, par défaut 07:00) ; la bannière apparaît si `last_run.at` n'est pas d'aujourd'hui (Paris) deux heures après cette heure, ou si `echecs` n'est pas vide.
5. **Doublons (choix).** Pas de rapprochement deviné à l'export. Deux lignes du tracker sont fusionnées seulement si un lien explicite existe : une note `doublon de #NNN` ou `republication de #NNN`, ou un champ `doublon_de` écrit par la routine dans `data/cap-offres.json`. La carte porte le numéro de la ligne au statut le plus avancé (sinon la plus ancienne) ; les demandes vont à ce numéro. Les sources sont les URL des lignes fusionnées et des lignes `doublon de #NNN` de `pipeline.md`.
6. **Écartées du triage (choix).** `data/discard.log` ne donne que date, URL et raison : l'entreprise et le poste sont lus dans `scan-history.tsv` par la clé d'URL (`url-key.mjs`) ; à défaut, le nom d'hôte. Les raisons anciennes s'affichent telles quelles. Le format du journal (fichier système) n'est pas changé.
7. **Maquette (réponse).** La maquette validée est gardée dans la couche utilisateur, `data/maquettes/2026-12-04-cap-evolution.dc.html` (données fictives). Elle fait foi pour la disposition, l'ordre des blocs et l'animation ; ce document fait foi pour les règles.
8. **Rocade et communes repères (choix).** Aucun nouvel hôte. Les communes repères sont celles des offres présentes, plus une courte liste de communes dans `config/profile.yml` (`cap_tri.reperes`), géocodées par l'API Adresse. La rocade est un tracé simplifié passant par quelques points nommés du profil (`cap_tri.rocade`, géocodés de même) ; si un point manque, la rocade n'est pas dessinée.
9. **Recherche du recruteur (choix).** Seulement pour les offres gardées **sans** contact de dossier, au plus 5 par routine, après « ce qui t'attend ». L'Expert garde sa recherche pour les dossiers. Priorité d'affichage inchangée (§ 7).
