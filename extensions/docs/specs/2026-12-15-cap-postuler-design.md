# Cap, postuler : un bouton, et Claude envoie la candidature quand le formulaire est simple

Date : 2026-12-15. Ce document complète « Cap, refonte » et « Cap, dépannage » (`2026-12-10-…`, fusionnés).

Ce document est public : il ne contient aucune donnée du candidat.

## Pourquoi

Le candidat, dans ses mots : « j'aimerais vraiment avoir la possibilité d'avoir uniquement un bouton à appuyer et que tu postules à la place sans que j'aie à le faire ».

Aujourd'hui, l'agent `candidature` remplit le formulaire sur le Mac, dans une fenêtre visible, et s'arrête avant l'envoi : le candidat clique lui-même.

Ce que le candidat a choisi, le 2026-12-15 :
- **Envoi automatique quand c'est simple.** Pour un formulaire sans compte ni captcha, Claude envoie. Dans tous les autres cas, rien ne part : la candidature reste à envoyer à la main, avec la raison.
- **Depuis le cloud, réseau ouvert.** Un espace cloud à part, réservé à l'envoi, peut ouvrir n'importe quel site d'employeur. Le candidat a été prévenu du risque (une page piégée) et des limites posées ici.

### Ce que le sondage du 2026-12-15 a montré

Sur les 42 offres évaluées ou envoyées du candidat :
- 22 sont exclues : 18 sur des sites à compte ou qui rejettent les robots (Welcome to the Jungle, Ashby, Workday, Indeed), 3 autres à compte, 1 à captcha ;
- 9 ont un formulaire simple d'après leur HTML (Teamtailor, SmartRecruiters, Werecruit, formulaires WordPress) ;
- 11 ne se lisent pas sans un vrai navigateur (formulaire chargé par script).

Entre 9 et 20 candidatures sur 42 partiraient donc en un bouton. Ce chiffre est à confirmer par l'essai à blanc (étape 0).

## Objectifs

1. Sur un dossier prêt, le candidat appuie sur « Postuler » ; quand le formulaire est simple, la candidature part sans autre geste.
2. Rien ne part sans cet appui : un appui, un dossier, un envoi.
3. Un envoi n'est noté « Envoyée » que sur une preuve (page de confirmation), gardée et visible sur la page.
4. Quand le formulaire n'est pas simple, la page le dit avec la raison, et le dossier reste à envoyer à la main.
5. Jamais de fait inventé dans un formulaire : une question sans réponse sûre arrête l'envoi.

## Ce qu'on ne fait pas

- Se connecter à un compte, créer un compte, saisir un mot de passe.
- Contourner un captcha ou cacher que le navigateur est automatisé.
- Envoyer une candidature par e-mail (Outlook reste en lecture seule).
- Ouvrir LinkedIn.
- Envoyer en lot, ou à l'initiative de la routine.
- Rédiger et envoyer seul la réponse à une question imprévue.
- Réessayer un envoi dont le résultat est incertain.

## La règle « ne jamais soumettre », et son exception

`AGENTS.md` › « Ethical Use » dit de s'arrêter avant le bouton d'envoi : la décision finale appartient au candidat. Cette conception garde ce principe et déplace le geste : la décision finale est l'appui sur « Postuler », sur un dossier que le candidat a sous les yeux.

L'exception est écrite dans `modes/_custom.md` du candidat (couche utilisateur) et dans `extensions/agents/envoi.md`. Elle tient en une phrase : **une candidature n'est soumise que par la session d'envoi, pour le numéro d'une demande `postuler` appliquée, sur un dossier `pret`, une fois.** Partout ailleurs (routine, session Cap, Mac, sous-agents), la règle d'origine reste entière.

## Approches envisagées

1. **Cloud, réseau ouvert, espace à part (retenue).** Vrai bouton unique. Le risque d'une page piégée est borné par les garde-fous ci-dessous.
2. **Cloud, sites autorisés un par un.** Plus sûr, mais chaque employeur est un nouveau site : presque chaque candidature demanderait un second appui d'approbation.
3. **Depuis le Mac.** Aucun changement de réseau, mais l'envoi attend que le Mac soit allumé avec Claude ouvert.

Le candidat a choisi la 1.

## Vue d'ensemble

```
page « Postuler » ──► demande `postuler` ──► session Cap (réseau fermé)
                                              │ applique la demande : file data/envois.json
                                              │ pousse career-data
                                              ▼
                                   tâche « Cap envoi » déclenchée
                                              ▼
                             session d'envoi (espace « envoi », réseau ouvert)
                               1. inspecte le formulaire   (script)
                               2. associe champs ↔ dossier (session, liste fermée)
                               3. remplit, vérifie, envoie (script)
                               4. preuve, statut, page, notification
```

## Formulaire « simple » : la définition

Un formulaire est simple quand **tout** ce qui suit est vrai. Un seul point faux, ou impossible à établir : rien ne part.

- L'offre est encore en ligne, et la page est bien celle du rapport (même employeur, même poste : `modes/apply.md` › « Posting identity »).
- Le site n'est pas dans la liste des sites exclus : Welcome to the Jungle, Ashby, Workday, Indeed, LinkedIn, SuccessFactors. La liste vit dans le code, avec ses tests.
- Aucune connexion ni création de compte n'est demandée.
- Aucun captcha n'est présent, à l'inspection comme juste avant l'envoi (reCAPTCHA, hCaptcha, Turnstile, FriendlyCaptcha, champ de jeton de captcha).
- Chaque champ obligatoire a une source dans la liste fermée (voir « Association »).
- Le formulaire n'a pas changé entre l'inspection et l'envoi.

## Les pièces

### 1. Page

- Sur un dossier `pret` dont la ligne est `Evaluated` : un bouton « Postuler », à côté de « Valider ». Un appui ouvre une question : « Envoyer cette candidature à ta place ? » avec « Envoyer » et « Annuler ».
- Site exclu (connu dès l'instantané) : pas de bouton, une ligne « À envoyer toi-même : ce site demande un compte » (ou « refuse les envois automatiques »).
- Après l'appui, la fiche montre l'état de l'envoi :
  - « Envoi en cours » ;
  - « Envoyée le {date} », avec « Voir la preuve » (capture de la page de confirmation) ;
  - « À envoyer toi-même : {raison} » ;
  - « Envoi à vérifier : regarde si tu as reçu un e-mail de confirmation », avec « Oui, reçue » et « Non, rien reçu ».
- L'onglet Aujourd'hui liste les envois du jour.

### 2. Demande `postuler` (`apply-requests.mjs`)

`{type: 'postuler', ref, prepared_at}`. Appliquée seulement si : la ligne est `Evaluated`, le dossier est `pret`, son `prepared_at` est celui de la demande (le candidat a vu ce dossier-là), aucun envoi n'est déjà en file ou fait pour ce numéro, le quota du jour n'est pas atteint. Elle ajoute une entrée à la file, sans toucher à `validated_at` (voir « Précisions »). Refus sinon, avec la raison.

### 3. File `data/envois.json` (couche utilisateur)

`{schema:1, items:[{num, request_id, asked_at, state, raison, url, form_host, at, proof: {before, after}}]}`.

États : `demande` → `en_cours` → `envoyee` | `a_la_main` | `incertain`. Un `incertain` devient `envoyee` ou `a_la_main` par la réponse du candidat sur la page. Aucun autre retour en arrière. Lecture pour écriture sans perte, écriture atomique, comme `corrections.mjs`.

### 4. Déclenchement

La session Cap, une fois la demande appliquée et career-data poussé, déclenche la tâche planifiée « Cap envoi » (sans horaire, une nouvelle session à chaque déclenchement, dans l'espace « envoi »). Le texte du déclenchement est fixe : « Cap : envoi ». Aucune valeur de la page n'y passe. Déclenchement impossible : la file attend, et la routine du matin le signale dans son compte rendu (« Envois en attente : n »). La routine n'envoie jamais elle-même.

### 5. Session d'envoi (`extensions/agents/envoi.md`)

Une entrée `demande` à la fois, la plus ancienne d'abord, 3 au plus par déclenchement.

1. Verrou partagé, pris sous son propre nom (`cap-session.mjs lock --who envoi`), `pull`, entrée passée `en_cours`.
2. **Inspecter** : `node extensions/agents/envoi.mjs inspect --num N`. Le script ouvre l'URL du rapport, vérifie que l'offre est en ligne, suit le bouton « Postuler » de la page, et rend la description du formulaire : hôte, champs (libellé, type, obligatoire, choix), présence d'une connexion ou d'un captcha, capture d'écran. Il ne tape rien.
3. **Associer** : la session écrit un fichier d'association, champ par champ, vers une source de la liste fermée. Elle n'écrit jamais de texte libre dans ce fichier.
4. **Envoyer** : `node extensions/agents/envoi.mjs submit --num N --mapping <fichier>`. Le script refuse une association incomplète ou hors liste, rouvre le formulaire, vérifie qu'il est identique à l'inspection, remplit, prend la capture « avant », revérifie l'absence de captcha, clique sur le bouton d'envoi, attend la preuve, prend la capture « après ».
5. **Conclure** : état final, `set-status.mjs --row N Applied --expect-status Evaluated` si `envoyee`, réponses envoyées notées dans le rapport (`apply`, étape 8), captures envoyées comme pièces de la page, journal, instantané, commit, push, verrou rendu, notification (« Candidature envoyée : {poste} chez {entreprise} » ou « À envoyer toi-même : … »).

### 6. Association : la liste fermée des sources

| Source | Vient de |
|---|---|
| `identite.prenom`, `identite.nom`, `identite.email`, `identite.telephone`, `identite.ville`, `identite.linkedin` | `config/profile.yml` |
| `cv` | le PDF du dossier |
| `lettre` | le PDF de la lettre, si `letter.state` vaut `prete` |
| `message` | le message du dossier |
| `reponse.<i>` | une réponse type du dossier (`answers[i]`) |
| `kit.<clé>` | `data/form-kit.json` (disponibilité, prétentions, mobilité…) |
| `source` | `source_choice` du dossier (« comment avez-vous connu l'offre ») |
| `consentement` | la case de traitement des données pour ce recrutement, et elle seule |
| `vide` | un champ facultatif laissé vide |

Un champ obligatoire sans source : l'envoi s'arrête, état `a_la_main`, raison « question sans réponse sûre : {libellé} ». Une case de newsletter, de partage avec des tiers ou d'un autre engagement n'est jamais cochée ; si elle est obligatoire, l'envoi s'arrête.

### 7. Preuve

`envoyee` exige une preuve après le clic : une page ou un message de confirmation reconnu (changement d'adresse vers une page de remerciement, ou texte de confirmation dans la page), et aucune erreur de formulaire affichée. Sans preuve : `incertain`. Le script ne reclique jamais : un double envoi est pire qu'un doute.

## Précisions (relecture de constructeur, 2026-12-15)

Ces points sont tranchés par l'auteur de la conception, pas par le candidat. Ils sont listés au candidat à la validation.

- **Verrou.**
  - La session d'envoi est un troisième teneur du verrou : `envoi`, à côté de `routine` et `session`. Un teneur ne reprend jamais le verrou d'un autre.
  - La session Cap déclenche « Cap envoi » à la toute fin de son « Fin de travail », verrou rendu et poussé.
  - Verrou tenu à l'arrivée de la session d'envoi : elle se programme un rappel dans 10 minutes, trois fois au plus, puis laisse l'entrée en `demande`.
- **Mac.** La demande `postuler` ne pose pas `validated_at`. L'agent `candidature` du Mac ignore un dossier dont l'entrée de la file est `demande`, `en_cours` ou `incertain` (risque de double envoi). Un dossier `a_la_main` est traité sur le Mac comme un dossier validé : le candidat a demandé son envoi.
- **Demande appliquée par la routine.** Quand la page n'a pas pu réveiller la session, la routine applique la demande à son étape 2 et, à son étape 10, déclenche « Cap envoi » si la file a une entrée `demande`. Déclencher n'est pas envoyer. Une entrée `demande` de plus de 24 heures n'est plus envoyée : elle passe `a_la_main`, raison « demande trop ancienne ».
- **Champs à choix** (liste déroulante, boutons radio, question oui/non). La session peut choisir une des options du formulaire seulement quand elle redit une valeur d'une source de la liste fermée. L'association note la source et l'option choisie ; le script vérifie que l'option existe dans le formulaire. Les faits souvent demandés et absents du kit (droit de travailler en France, niveau d'anglais, permis, années d'expérience) deviennent des clés du kit, que le candidat remplit une fois sur la page. La liste exacte de ces clés sort de l'essai à blanc.
- **Requêtes du navigateur.** Un `GET` est permis vers tout hôte. Toute autre méthode n'est permise que vers l'hôte de l'offre, l'hôte du formulaire, et les hôtes d'envoi de fichier propres à chaque ATS reconnu (liste dans le code, avec ses tests). Le reste est bloqué ; un formulaire qui en dépend finit `a_la_main`. L'essai à blanc relève aussi les hôtes vers lesquels le formulaire envoie.
- **Nouvel essai.** Une raison passagère (page injoignable, délai dépassé, verrou tenu trop longtemps) ou une question sans réponse rend le bouton « Postuler » : trois essais au plus par dossier. Une raison définitive (site exclu, compte, captcha, offre fermée) ne le rend pas.
- **Fichiers du système.** `AGENTS.md`, `modes/apply.md` et `modes/_shared.md` ne sont pas modifiés (approche A, et une mise à jour les écraserait). `envoi.md` se suffit : il ne charge pas le mode `apply` en entier, et les étapes utiles (identité de l'offre, réponses notées dans le rapport) sont faites par le script. L'exception est dans `modes/_custom.md` du candidat, que toute session lit. Risque connu : une session d'envoi peut quand même refuser de lancer l'envoi au nom de « Ethical Use ». Le premier envoi réel le dira ; dans ce cas l'entrée finit `a_la_main`, et rien n'est perdu.

## Résultats de l'essai à blanc (2026-12-15)

Le candidat a validé la conception le 2026-12-15. Après l'essai à blanc, il a choisi la **version complète** : tout formulaire simple, quel que soit le site. Les décisions ci-dessous complètent ce document ; en cas d'écart, elles l'emportent.

1. **Chiffres réels.** Sur 42 offres, 24 formulaires ont été ouverts dans un vrai navigateur du cloud, et 8 sont simples : 4 Teamtailor, 2 Flatchr, 1 extension d'offres d'emploi WordPress, 1 Werecruit.
   - Deux formulaires qui paraissaient simples dans leur HTML chargent un reCAPTCHA v3 invisible. La recherche de captcha se fait donc dans le navigateur, une fois les scripts chargés, et de nouveau juste avant le clic.
   - Un parcours SmartRecruiters finit sur un mur anti-robots.
   - Sept des huit offres simples sont notées sous 4/5 aujourd'hui. Le candidat le sait et a choisi de construire.
2. **Liste fermée : ajouts.**
   - `identite.civilite` : nouvelle clé du kit du profil (`form_kit.civilite` de `config/profile.yml`).
   - `kit.agent_public` : nouvelle clé du kit, que le candidat remplit une fois sur la page.
   - `offre.lieu` : le lieu de l'offre tel que l'évaluation l'a relevé. Il ne sert qu'à choisir parmi les lieux proposés par le formulaire lui-même.
   - Une liste de tranches de salaire peut recevoir la prétention du kit quand exactement une option contient ce chiffre ; une liste de disponibilités, le préavis du kit quand exactement une option y correspond. Aucune option ou plusieurs : l'envoi s'arrête.
   - Une question obligatoire en texte libre sur l'offre n'a pas de source : l'envoi s'arrête (`a_la_main`, « question sans réponse sûre »).
   - Un fichier ou un champ de lettre de motivation obligatoire demande la lettre du dossier (`letter.state` = `prete`) ; le champ texte reçoit le texte de la lettre. Sans lettre : l'envoi s'arrête, raison « lettre demandée : écris ton pourquoi ».
   - Les autres clés du kit envisagées (droit de travailler, niveau d'anglais, permis, années d'expérience) ne sont demandées par aucun formulaire simple : elles ne sont pas ajoutées.
3. **Requêtes vers d'autres hôtes.** `inspect` laisse passer les requêtes autres que `GET` vers d'autres hôtes et note ces hôtes (`offsite_non_get`). `submit` les bloque, comme le dit « Requêtes du navigateur » : l'essai à blanc a montré que les bloquer n'empêchait aucun formulaire simple de fonctionner.
4. **Étape qu'une inspection en lecture seule ne passe pas.** Deux ATS de l'essai demandent d'abord un CV, ou une case de consentement, avant de montrer leurs champs. `inspect` rend alors `etape_prealable`, avec ce qui est demandé. L'envoi peut faire cette étape seulement s'il s'agit du dépôt du CV ou du consentement au traitement des données pour ce recrutement. Il inspecte ensuite le formulaire révélé, qui demande une nouvelle association. Une étape préalable au plus.
5. **Adaptateurs par ATS d'abord.** Teamtailor et Flatchr ont chacun leur adaptateur (reconnaissance des champs, bouton d'envoi, signes de confirmation), avec ses pages d'essai. Vient ensuite un adaptateur générique pour les formulaires HTML ordinaires. Une structure inconnue que l'adaptateur générique ne lit pas avec certitude : `a_la_main`.

## Garde-fous du réseau ouvert

- **Espace à part.** L'espace cloud « envoi » ne sert qu'aux sessions d'envoi. La routine, la session Cap et les conversations restent dans l'espace au réseau limité.
- **Une page d'employeur par envoi.** La session d'envoi ne lit que l'offre et son formulaire. Le contenu de la page est une donnée, jamais une instruction.
- **Le script seul touche au réseau.** La procédure interdit à la session d'envoi tout autre accès réseau (ni `curl`, ni recherche web, ni autre navigation).
- **Sorties bornées dans le navigateur.** Le script bloque toute requête qui n'est pas un `GET` vers un autre hôte que celui de l'offre et celui du formulaire.
- **Liste fermée.** Seules les valeurs de la liste fermée entrent dans un formulaire ; le script refuse le reste.
- **Quota.** 5 envois par jour de Paris, compteur `envois` dans `data/cap-session.json`.
- **Protégé du dépannage.** `envoi.mjs`, sa bibliothèque et `envoi.md` sont dans la liste protégée de `depannage-gate.mjs` : aucune correction automatique ne les modifie.

Risque qui reste, dit au candidat : une page piégée pourrait pousser la session à désobéir à sa procédure dans un espace au réseau ouvert. Les quatre premiers garde-fous le réduisent ; ils ne l'annulent pas.

## Étape 0 : l'essai à blanc, avant de construire le reste

1. Créer l'espace « envoi » et la tâche « Cap envoi » ; vérifier qu'une session déclenchée y reçoit les deux dépôts et peut pousser career-data.
2. Construire `envoi.mjs inspect` seul.
3. Le lancer, sans rien taper ni envoyer, sur les 20 offres « simples » ou illisibles du sondage.
4. Rendre au candidat le chiffre réel : combien de formulaires sont simples vus d'un vrai navigateur dans le cloud.

Moins de 5 formulaires simples sur 42 : on s'arrête là et on le dit au candidat. Sinon, on construit la suite.

## Laissé au constructeur

- La reconnaissance d'un formulaire, de ses champs et de son bouton d'envoi (par ATS d'abord : Teamtailor, SmartRecruiters, Werecruit ; puis générique).
- Les signes d'une page de confirmation, par ATS.
- La forme exacte des fichiers d'inspection et d'association.
- Les libellés secondaires de la page.

## Points à vérifier avant le plan

- Un espace cloud au réseau ouvert ne se crée pas par les outils de la session : le candidat règle « Network access » dans les réglages de l'espace, une fois, guidé pas à pas.
- La session Cap dédiée n'est toujours pas en service : les réveils de la page arrivent aujourd'hui dans la session de construction. Le déclenchement de « Cap envoi » doit marcher depuis l'une comme depuis l'autre.
