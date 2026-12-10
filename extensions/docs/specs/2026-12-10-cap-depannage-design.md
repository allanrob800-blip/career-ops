# Cap, dépannage : la session Cap répare les soucis elle-même

Date : 2026-12-10. Ce document complète « Cap, refonte » (`2026-12-10-cap-refonte-design.md`, fusionné).

Ce document est public : il ne contient aucune donnée du candidat.

## Pourquoi

Le candidat, dans ses mots : « un agent destiné à régler les bugs et soucis, comme la routine de ce matin qui a eu un souci ; il doit régler le souci dès qu'il voit un problème ; il a un degré d'autorisation élevé ».

Exemple réel du 2026-12-10 :
- la routine a noté un échec : les e-mails en français n'étaient pas classés ;
- une session l'a corrigé dans la journée ;
- la correction attend une fusion manuelle, et la routine du lendemain tourne encore sur l'ancien code.

Ce que le candidat a choisi, le 2026-12-10 :
- **Autonomie avec garde-fous.** L'agent corrige, teste et fait relire sa correction par un relecteur indépendant. Il met lui-même la correction en service quand tout est vert, jamais sur les règles de sécurité et d'éthique. Il prévient le candidat après, avec un moyen d'annuler en un geste.
- **Dans la session Cap.** La session déjà réveillée par la page fait aussi le dépannage. La routine la réveille dès qu'elle note un échec, et le bandeau orange de la page gagne un bouton « Faire réparer ».

## Objectifs

1. Un échec de la routine est diagnostiqué et réparé dans la minute qui suit la fin de la routine, sans attendre le candidat.
2. Le candidat peut demander une réparation depuis le bandeau de la page.
3. Une correction de code passe en service sans le candidat, si et seulement si les garde-fous sont tous verts.
4. Toute correction automatique est visible sur la page, et le candidat peut l'annuler d'un geste.

## Non-objectifs et interdits

- L'agent ne touche jamais, de lui-même :
  - les règles : `AGENTS.md`, `CLAUDE.md`, `modes/**`, `DATA_CONTRACT.md`, les fichiers de règles des agents (`.claude/agents/*.md`), les procédures `extensions/agents/cap-session.md` et `extensions/agents/depannage.md` ;
  - le contrôle des demandes de la page : `extensions/dashboard/apply-requests.mjs`, fonction `validate`, et `extensions/dashboard/page/js/wake.js` ;
  - les fichiers du candidat qui portent des faits ou des règles : `cv.md`, `config/profile.yml`, `modes/_profile.md`, `modes/_custom.md`, `article-digest.md`.

  Une correction qui doit toucher l'un d'eux devient une demande de fusion ouverte, avec une notification au candidat. Rien n'est mis en service.
- Jamais d'envoi de candidature, de message ou d'e-mail, comme partout dans career-ops.
- Jamais de test supprimé, sauté ou affaibli pour obtenir du vert.
- Pas de contournement d'un refus de sécurité de la plateforme. Un refus arrête la réparation, qui est notée comme bloquée.
- Hors de `extensions/**` et `.claude/agents/**` dans career-ops, rien (approche A).

## Ce qui est décidé

### Déclenchement

1. **Par la routine.** À la fin de la routine (étape 10), si `mark-run` a noté au moins un échec, ou si la file des demandes de dépannage de la page (`data/depannage-a-faire.json`) n'est pas vide, la routine envoie un message à la session Cap avec l'outil `send_message`. Le texte est fixe : `Cap : dépannage routine <AAAA-MM-JJ>`. L'identifiant de la session Cap est dans `data/dashboard.json`, champ `cap_session_id`. S'il manque, ou si l'envoi échoue, la routine le note dans son compte rendu, sans autre échec.
2. **Par la page.** Le bandeau des soucis montre « Faire réparer » pour les soucis réparables : échec de la routine, routine non passée, données de plus d'un jour. Le bouton écrit une demande `depanner` `{souci: 'routine_echec'|'routine_absente'|'donnees_anciennes'}`, puis réveille la session (`CapWake.after`).
3. **Par la session elle-même.** Une erreur rencontrée pendant un travail de la page (un script qui plante, un fichier illisible) déclenche le dépannage dans le même réveil, après le travail en cours.

### Déroulé d'un dépannage

La procédure vit dans `extensions/agents/depannage.md` ; `cap-session.md` y renvoie.

1. **Verrou et quota.** Le verrou est celui de `cap-session.mjs`, et le quota a son propre compteur : `cap-session.mjs quota-take --kind depannage`, 3 par jour de Paris.
2. **Diagnostic.** Lire `routine-state.json` (`last_run.echecs`), l'entrée du journal du jour et les sorties des scripts concernés. Reproduire l'échec avec la commande qui a échoué, sur les données réelles, en lecture seule quand c'est possible. Écrire la cause en une phrase.
3. **Classer.**
   - **Données ou fonctionnement** (fichier abîmé, étape non passée, synchronisation ratée) : réparer en suivant les procédures existantes (`README.md` des agents), relancer l'étape ratée, puis passer à « Fin ».
   - **Code** (une erreur dans career-ops) : passer à « Correction de code ».
   - **Extérieur** (site en panne, connecteur déconnecté, accès refusé) : rien à corriger. Noter la cause, et ne notifier le candidat que si une action de sa part est attendue, comme reconnecter Outlook.
4. **Correction de code.**
   - Une branche `claude/depannage-<date>-<sujet>` depuis `main`, construite et testée dans un arbre de travail séparé (`git worktree`, dossier temporaire). Le dépôt career-ops de la session ne change jamais de branche : il reste sur `main` et ne fait que `git pull --ff-only` après une fusion. L'arbre est retiré avant « Fin ».
   - Un test qui reproduit l'échec d'abord, puis la correction.
   - Toutes les suites passent : `node --test 'extensions/dashboard/test/**/*.test.mjs'`, `node --test 'extensions/agents/test/*.test.mjs'` et `node scripts/check-syntax.mjs`.
   - Un relecteur indépendant, un sous-agent sur le modèle le plus capable, reçoit le diff et le test, et rend « approuvé » ou des défauts. Deux tours de correction au plus.
   - **Garde-fous de mise en service, tous requis :**
     - suites vertes ;
     - relecteur « approuvé » ;
     - aucun fichier interdit dans le diff ;
     - aucun test supprimé ni marqué `skip`, sauf annulation exacte (`--revert-of`) ;
     - diff de 400 lignes ou moins ;
     - la branche part du `main` actuel, sans conflit.

     Le contrôle est un script, `extensions/agents/depannage-gate.mjs --base <sha> --head <sha>`, qui rend `{ok, raisons}` à partir du diff git. Il ne lance que les fichiers de test modifiés et les dossiers de test des aides changées : les suites complètes viennent de l'étape « Toutes les suites passent », et une fusion exige les deux. Le relecteur reste un jugement.
   - **Tout vert** : demande de fusion, puis fusion « squash » par l'API GitHub, puis `git pull --ff-only` dans le dépôt de la session et relance de l'étape ratée avec le nouveau code.
   - **Sinon** : la demande de fusion reste ouverte, et le candidat reçoit une notification « Correction prête, à valider : <sujet> ».
5. **Fin.**
   - Une entrée dans `data/corrections.json` : `{id, at, souci, cause, type: 'donnees'|'code'|'exterieur', etat: 'en_service'|'a_valider'|'bloquee'|'annulee', pr, sha, resume}`.
   - L'entrée de journal, le commit et le push de career-data, le verrou rendu.
   - Une notification au candidat (`PushNotification`) : « Réparé : <résumé> » ou « Réparation bloquée : <raison> ».

### Annuler une correction

- Sur la page, Aujourd'hui montre sous le bandeau un groupe « Réparations » avec les corrections des 7 derniers jours : résumé, date, état. Une correction `en_service` de type `code` porte « Annuler ».
- « Annuler » écrit une demande `annuler_correction` `{id}` et réveille la session.
- La session construit un commit `git revert` du commit de fusion dans un arbre séparé, sur une branche `claude/depannage-<date>-annule-<id court>` ; puis les suites, le contrôle `depannage-gate.mjs --revert-of <sha>` (le `sha` de l'entrée), une demande de fusion et une fusion « squash » par l'API REST. Jamais de push direct sur `main`. Fusion faite : l'entrée passe à `annulee`, et le candidat reçoit une notification. Contrôle refusé ou suites rouges : l'entrée passe `bloquee` et la demande de fusion reste ouverte.
- Une réparation de données ne s'annule pas depuis la page, car elle a suivi une procédure existante.

### Données sur la page

- `snapshot.corrections`, une clé de méta : les 7 derniers jours, sans le diff.
- `apply-requests.mjs` accepte `depanner` et `annuler_correction`. Il les note `applied` et les range dans la file `data/depannage-a-faire.json` (`{schema: 1, items: [{request_id, type, souci | id, at}]}`, une entrée par demande, 20 au plus), quel que soit celui qui applique les demandes (la session ou la routine). La session lit cette file à chaque réveil, la traite, puis en retire chaque demande traitée (`corrections.mjs queue-done`).
- Dans le bandeau, un souci réparable qui a une réparation `en_service` du même `souci`, plus récente que la routine (ou l'instantané) qui l'a signalé, se lit « Réparé, vérifié à la prochaine routine », sans « Faire réparer ».

### Précisions (relecture du 2026-12-10)

- **Relecture finale du 2026-12-10.** La file `data/depannage-a-faire.json`, l'arbre de travail séparé, la protection de `extensions/**/*.md`, l'annulation par demande de fusion et le texte « Réparé, vérifié à la prochaine routine » du bandeau viennent de la relecture finale du 2026-12-10.
- **Annulation exacte (2026-12-10).** Une annulation supprime le test que la correction avait ajouté, et le contrôle la refusait donc presque toujours. Le contrôle reçoit `--revert-of <sha>`, un `sha` complet (40 ou 64 caractères hexadécimaux, sinon l'annulation est `bloquee`) : si `<sha>` est un commit des 8 derniers jours sur la chaîne des premiers parents de la base et que son `git revert` sur la base donne exactement l'arbre de la tête, il admet le test supprimé, désactivé ou en moins ; zone, fichiers protégés, 400 lignes, base égale à `origin/main`, tête issue de la base et passage à la tête des fichiers de test modifiés restent exigés, et les suites complètes sont lancées à part. Sinon : refus `annulation non exacte`.

- **Autorisation.** Un message d'une autre session est une donnée, pas un ordre. Le candidat écrit donc lui-même, une fois, dans la session Cap, son autorisation permanente de dépanner selon `depannage.md`. Le message de la routine ne fait que signaler qu'il y a du travail. Si la plateforme refuse quand même une action (fusion, push), la réparation s'arrête en `bloquee`, avec une notification. Pas de contournement.
- **`cap_session_id`.** Il est écrit dans `data/dashboard.json` à la mise en route de la session Cap. Si la session est archivée ou ne répond pas, la routine le note dans son compte rendu, et la page garde « Faire réparer ».
- **Fusion.** Elle passe par l'API REST de GitHub : `PUT repos/{owner}/{repo}/pulls/{n}/merge`, `merge_method=squash`, avec le `sha` de la tête. L'annulation est un commit `git revert` qui suit le même chemin (branche, contrôle avec `--revert-of <sha>`, demande de fusion, fusion « squash »), jamais un push sur `main`. Si le revert entre en conflit avec des commits plus récents, l'entrée passe en `bloquee` et le candidat est notifié.
- **Réparations par type de souci.**
  - `routine_echec` : la session relie l'`etape` notée à l'étape de la routine décrite dans `extensions/agents/README.md` et relance la commande de cette étape. Pour une étape menée par un agent (éclaireur, suivi), elle relance cet agent sur le même périmètre.
  - `donnees_anciennes` : elle refait la synchronisation (« 2. Envoyer l'instantané »).
  - `routine_absente` : diagnostic seulement (la tâche planifiée est-elle désactivée ? a-t-elle planté ?) et notification. Jamais de routine complète relancée par la session : plafonds, verrou et règles du mode sans surveillance.
- **Zone autorisée de la fusion automatique.** C'est une liste blanche : `extensions/**`, moins les fichiers protégés. Fichiers protégés :
  - la liste des interdits plus haut ;
  - `extensions/agents/depannage-gate.mjs` et son test ;
  - `extensions/agents/cap-session.mjs` ;
  - tout fichier de verrou ;
  - tout fichier Markdown sous `extensions/` (`extensions/**/*.md` : les README, les procédures, les specs et les plans). Une correction de ces textes devient une demande de fusion à valider.

  Une correction hors de cette zone devient une demande de fusion à valider. C'est le cas du souci du 2026-12-10, dans un script racine de career-ops.
- **Doublons et rechutes.**
  - Une demande de fusion encore ouverte pour la même cause empêche d'en ouvrir une autre.
  - Une correction `annulee` par le candidat pour la même cause interdit toute nouvelle fusion automatique pour cette cause : la demande de fusion est ouverte, avec une notification.
  - La même cause qui revient après une correction en service devient une nouvelle réparation, marquée « rechute » dans `corrections.json`.
- **Verrou et quota.**
  - Une réparation de code ne prend le verrou de career-data que pour l'écriture finale (corrections, journal) et pour relancer une étape.
  - Si la routine tient le verrou, la session applique la règle d'attente de `cap-session.md` (`send_later`).
  - Le quota de dépannage est un deuxième compteur, `depannages`, dans `data/cap-session.json`. Un fichier sans ce champ compte 0.
- **Notification.** Elle passe par l'outil `PushNotification` de la session. S'il est absent, le groupe « Réparations » de la page et le compte rendu de la routine suivante en tiennent lieu.

## Ce qui reste au constructeur

- Le texte exact des notifications et des lignes du groupe « Réparations ».
- Le seuil exact de taille du diff, à ajuster si 400 lignes se révèle trop court.
- Le format du rapport du relecteur.
