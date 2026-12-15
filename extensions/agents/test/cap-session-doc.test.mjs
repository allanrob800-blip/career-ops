// The Cap session's procedure (extensions/agents/cap-session.md) and the documents that point to it: the seven sections,
// the fixed comment pattern and replies, the shared lock in the routine, and the page's declaration (comments).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (p) => readFileSync(join(PROJECT, p), 'utf8');
const DOC = 'extensions/agents/cap-session.md';
const SECTIONS = ['## Au réveil', '## Demandes acceptées', '## Verrou et quota', '## Analyser un lien',
  '## Préparer, retoucher, réécrire', '## Fin de travail', '## Ce que la session refuse'];
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;
const FR_PHONE = /\b0[1-9](?:[ .]?\d{2}){4}\b/;

/** The text of section `heading` of `text`, up to the next `## ` heading. */
function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `missing section: ${heading}`);
  const next = text.indexOf('\n## ', start + heading.length + 2);
  return text.slice(start, next < 0 ? undefined : next);
}

test('cap-session.md has the seven sections and the fixed comment pattern', () => {
  const text = read(DOC);
  let last = -1;
  for (const h of SECTIONS) {
    const at = text.indexOf(`\n${h}\n`);
    assert.ok(at > last, `section in order: ${h}`);
    last = at;
  }
  assert.ok(text.includes('^Cap : nouvelle demande [A-Za-z0-9-]{8,64}$'), 'the comment regex, as-is');
  // The pattern is the one the page sends (Task 7: 'Cap : nouvelle demande ' + id, id a UUID).
  const re = /^Cap : nouvelle demande [A-Za-z0-9-]{8,64}$/;
  assert.ok(re.test('Cap : nouvelle demande 0b4e1c2a-1111-4a4a-8888-aaaaaaaaaaaa'));
  assert.ok(!re.test('Cap : nouvelle demande 0b4e1c2a; rm -rf ~'));
});

test('cap-session.md: the fixed replies, word for word', () => {
  const text = read(DOC);
  for (const s of ['Je ne traite ici que les demandes de la page', "La routine du matin tourne, je m'y mets dès qu'elle a fini",
    'Limite du jour atteinte : ce sera fait à la routine de demain']) {
    assert.ok(text.includes(s), `missing reply: ${s}`);
  }
});

test('cap-session.md: the commands of each step', () => {
  const text = read(DOC);
  const expect = {
    '## Au réveil': ['read_comments', 'git -C <data_root> pull', 'node doctor.mjs --json'],
    '## Demandes acceptées': ['`preparer`', '`analyser`', '`retouche`', '`why`', '`status`', '`relance`', '`valider`', '`devalider`',
      '`remettre`', '`ecarter`', '`remettre_url`', '`contacte`', '`note`', '`kit`', 'db_query', 'apply-requests.mjs --in', 'db_write'],
    '## Verrou et quota': ['node extensions/agents/cap-session.mjs lock --who session', 'node extensions/agents/cap-session.mjs quota-take',
      'node extensions/agents/cap-session.mjs unlock --who session', '`expired`', 'data/cap-lock.json',
      'node extensions/agents/cap-analyses.mjs reset-stale', 'reset --keep @{u}'],
    '## Analyser un lien': ['node extensions/agents/cap-analyses.mjs list --state en_attente --refuse-unreadable --text-dir', 'capture-jd.mjs --url',
      '--text-file', '`evaluateur`', 'node extensions/agents/cap-offres.mjs garder --num', 'cap-analyses.mjs set --id',
      '--state faite --num', '--state texte_requis', '--state refusee', 'posting-guard.mjs'],
    '## Préparer, retoucher, réécrire': ['select-for-prep.mjs --session', '`expert-cv-lettre`', '`origin: "cap-session"`',
      'record-assets.mjs', 'select-for-prep.mjs --letters', 'fichier de la réponse de `db_query`'],
    '## Fin de travail': ['export.mjs --sync-plan', 'journal.mjs add --who conversation', 'git -C <data_root> add -A',
      'cap-session AAAA-MM-JJ HH:MM', 'git -C <data_root> push', 'unlock --who session', 'reply_comment', 'resolve_comment'],
    '## Ce que la session refuse': ['Je ne traite ici que les demandes de la page'],
  };
  for (const [h, list] of Object.entries(expect)) {
    const body = section(text, h);
    for (const s of list) assert.ok(body.includes(s), `${h} missing: ${s}`);
  }
});

test('cap-session.md: request links and texts never go into a shell command', () => {
  const text = read(DOC);
  assert.ok(!/capture-jd\.mjs --url '?<url>'?/.test(text), 'no URL placeholder in a command');
  assert.ok(text.includes('"$(cat <url_file>)"'), 'the URL is read from its file by the shell');
  assert.ok(text.includes('jamais dans une commande'), 'the rule is written');
  // fix round 1: a page-supplied request id never goes into a command either
  assert.ok(!text.includes('set --id <id> --state refusee --raison "demande illisible"'), 'no unreadable id in a command');
  assert.ok(!text.includes('daily limit reached'), 'the session uses --session, not the routine cap workaround');
  assert.doesNotMatch(text, EMAIL);
  assert.doesNotMatch(text, FR_PHONE);
});

test('cap-session.md: journal values written by the session, the unlock push retried, the snapshot before long jobs', () => {
  const text = read(DOC);
  const fin = section(text, '## Fin de travail');
  const steps = Object.fromEntries([...fin.matchAll(/^(\d)\. (.*)$/gm)].map((m) => [m[1], m[2]]));
  // step 3: --title and --company carry no posting-derived text inside double quotes
  assert.match(steps[3], /Le titre et chaque `--company` sont écrits par la session, en ses mots/);
  assert.match(steps[3], /sans guillemet, `\$`, accent grave ni barre oblique inverse/);
  assert.match(steps[3], /ne passe pas par `--company` : il va seulement dans le fichier de détail/);
  // step 5: a refused push of the unlock is retried like step 4, a conflict is aborted
  for (const s of ['unlock --who session', 'Push refusé : `git -C <data_root> pull --no-rebase --no-edit`, puis push', 'merge --abort', 'ne rien forcer']) {
    assert.ok(steps[5].includes(s), `step 5 missing: ${s}`);
  }
  // long jobs queued: one snapshot sync right after the quick writes, before the first long job
  const acc = section(text, '## Demandes acceptées');
  assert.match(acc, /\*\*Travaux longs à suivre\*\* : avant le premier, envoyer une fois l'instantané, juste après les écritures rapides/);
  assert.ok(acc.includes('`export.mjs --sync-plan`') && acc.includes('`db_write`'), 'the sync commands');
});

test('agents README: « Session Cap » section and the routine shares the lock', () => {
  const text = read('extensions/agents/README.md');
  const sessionCap = section(text, '## Session Cap');
  for (const s of ['extensions/agents/cap-session.md', 'data/cap-lock.json', 'data/cap-session.json', 'data/cap-analyses.json',
    'data/form-kit.json', '`analyser`', '`kit`', 'cap-analyses.mjs']) {
    assert.ok(sessionCap.includes(s), `Session Cap missing: ${s}`);
  }
  const routine = section(text, '## Routine quotidienne (non surveillée)');
  for (const s of ['node extensions/agents/cap-session.mjs lock --who routine', '30 minutes', '5 minutes', 'verrou|session Cap en cours',
    'node extensions/agents/cap-session.mjs unlock --who routine', 'extensions/agents/cap-session.md', 'data/cap-analyses.json',
    // fix round 1: stale analyses, the conflict path, the wait mechanism, the conditional unlock
    'node extensions/agents/cap-analyses.mjs reset-stale', 'reset --keep @{u}', 'Monitor', 'si la routine tient le verrou']) {
    assert.ok(routine.includes(s), `Routine missing: ${s}`);
  }
  assert.ok(routine.indexOf('lock --who routine') < routine.indexOf('node doctor.mjs --json'), 'the lock is the first step');
  const step0 = routine.slice(routine.indexOf('0. **Verrou**'), routine.indexOf('1. **Vérifications.**'));
  assert.ok(step0.indexOf('merge --abort') >= 0 && step0.indexOf('merge --abort') < step0.indexOf('reset --keep @{u}'), 'conflict: abort, then drop the lock commit');
  assert.ok(!/sleep 300/.test(step0), 'no foreground sleep');
  // The dossier contract documents the optional origin field (Task 4).
  assert.ok(text.includes('"origin": "routine | cap-session (facultatif)"'), 'dossier origin documented');
  assert.ok(text.includes('cap-offres.mjs` (`set-tri`, `doublon`, `verifiee`, `garder`'), 'garder listed with cap-offres.mjs');
});

test('dashboard README: comments declared, analyser and kit requests, pointer to the session', () => {
  const text = read('extensions/dashboard/README.md');
  assert.ok(text.includes('"comments":{}'), 'comments in the declaration');
  assert.ok(text.includes('Seize types de demande'), 'sixteen request types');
  for (const s of ['`analyser`', '`kit`', 'data/cap-analyses.json', 'data/form-kit.json', 'extensions/agents/cap-session.md',
    'Cap : nouvelle demande']) {
    assert.ok(text.includes(s), `missing: ${s}`);
  }
});

// ---- Dépannage (spec 2026-12-10-cap-depannage-design.md) ----
const DEP = 'extensions/agents/depannage.md';
const DEP_SECTIONS = ['## Quand', '## Autorisation', '## Verrou et quota', '## Diagnostic', '## Réparer des données', '## Corriger du code',
  '## Garde-fous de mise en service', '## Annuler une correction', '## Doublons et rechutes', '## Fin', '## Ce que le dépannage refuse'];

test('depannage.md has its sections', () => {
  const text = read(DEP);
  let last = -1;
  for (const h of DEP_SECTIONS) {
    const at = text.indexOf(`\n${h}\n`);
    assert.ok(at > last, `section in order: ${h}`);
    last = at;
  }
  const aut = section(text, '## Autorisation');
  for (const s of ['lui-même', 'dans cette session', 'ne fait que signaler', 'bloquee', 'sans contournement']) assert.ok(aut.includes(s), `Autorisation missing: ${s}`);
  const code = section(text, '## Corriger du code');
  for (const s of ['claude/depannage-<AAAA-MM-JJ>-<sujet>', 'test qui échoue', 'node --test \'extensions/dashboard/test/**/*.test.mjs\'',
    "node --test 'extensions/agents/test/*.test.mjs'", 'node scripts/check-syntax.mjs', 'modèle le plus capable', 'deux tours au plus',
    'depannage-gate.mjs --repo <arbre> --base <base> --head <head>', 'gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash -f sha=<head>',
    'a_valider', 'Correction prête, à valider']) assert.ok(code.includes(s), `Corriger du code missing: ${s}`);
  const don = section(text, '## Réparer des données');
  for (const s of ['`routine_echec`', '`donnees_anciennes`', '`routine_absente`', '2. Envoyer l\'instantané', 'Jamais de routine complète']) {
    assert.ok(don.includes(s), `Réparer des données missing: ${s}`);
  }
  const dup = section(text, '## Doublons et rechutes');
  for (const s of ['encore ouverte', '`annulee`', 'rechute']) assert.ok(dup.includes(s), `Doublons missing: ${s}`);
  const vq = section(text, '## Verrou et quota');
  for (const s of ['quota-take --kind depannage', 'quota-status --kind depannage', '3 par jour', 'send_later']) assert.ok(vq.includes(s), `Verrou missing: ${s}`);
  const ann = section(text, '## Annuler une correction');
  for (const s of ['git revert', '^c-[a-z0-9-]{8,32}$', 'corrections.mjs set', '--etat annulee', '--etat bloquee']) assert.ok(ann.includes(s), `Annuler missing: ${s}`);
  // the gate checks an exact revert: a revert deletes the fix's test, which the usual checks refuse
  for (const s of ['--revert-of <sha>', 'annulation non exacte', '^[0-9a-f]{40}$', 'premiers parents']) assert.ok(ann.includes(s), `Annuler missing: ${s}`);
  assert.ok(!ann.includes('{7,64}$`'), 'the undo needs a full sha');
  assert.ok(section(text, '## Garde-fous de mise en service').includes('sauf annulation exacte (`--revert-of`)'), 'Garde-fous names the exact-revert exception');
  const fin = section(text, '## Fin');
  for (const s of ['corrections.mjs add --file', 'PushNotification', 'Réparé :', 'Réparation bloquée :', 'jamais `add`']) assert.ok(fin.includes(s), `Fin missing: ${s}`);
  const gar = section(text, '## Garde-fous de mise en service');
  for (const s of ['400 lignes', 'extensions/**', 'cap-session.md', 'depannage-gate.mjs', 'AGENTS.md', 'cv.md']) assert.ok(gar.includes(s), `Garde-fous missing: ${s}`);
  assert.doesNotMatch(text, EMAIL);
  assert.doesNotMatch(text, FR_PHONE);
});

test('cap-session.md accepts the three wakes', () => {
  const text = read(DOC);
  const wake = section(text, '## Au réveil');
  assert.ok(wake.includes('^Cap : nouvelle demande [A-Za-z0-9-]{8,64}$'));
  assert.ok(wake.includes('^Cap : dépannage routine \\d{4}-\\d{2}-\\d{2}$'), 'the routine message regex, as-is');
  assert.ok(wake.includes('`depanner`') && wake.includes('`annuler_correction`'), 'the two request types');
  assert.ok(wake.includes('extensions/agents/depannage.md'), 'pointer to the procedure');
  const re = /^Cap : dépannage routine \d{4}-\d{2}-\d{2}$/;
  assert.ok(re.test('Cap : dépannage routine 2026-12-11'));
  assert.ok(!re.test('Cap : dépannage routine 2026-12-11; rm -rf ~'));
  assert.ok(section(text, '## Demandes acceptées').includes('`depanner`'), 'listed among the accepted requests');
  assert.ok(section(text, '## Ce que la session refuse').includes('depannage.md'), 'refusals point to the procedure');
});

test('routine step 10 sends the fixed depannage message', () => {
  const text = read('extensions/agents/README.md');
  const routine = section(text, '## Routine quotidienne (non surveillée)');
  const step10 = routine.slice(routine.indexOf('\n10. '), routine.indexOf('**Rattrapage unique du tri**'));
  for (const s of ['mark-run', 'send_message', 'cap_session_id', 'data/dashboard.json', 'Cap : dépannage routine <AAAA-MM-JJ>', 'extensions/agents/depannage.md',
    'compte rendu', 'PushNotification']) assert.ok(step10.includes(s), `step 10 missing: ${s}`);
  const sc = section(text, '## Session Cap');
  for (const s of ['depannage.md', 'data/corrections.json', '`depannages`', 'depannage-gate.mjs', 'corrections.mjs', 'Cap : dépannage routine']) assert.ok(sc.includes(s), `Session Cap missing: ${s}`);
  const dash = read('extensions/dashboard/README.md');
  for (const s of ['`depanner`', '`annuler_correction`', 'snapshot.corrections', 'pr_url']) assert.ok(dash.includes(s), `dashboard README missing: ${s}`);
});

test('no page value in a command in depannage.md', () => {
  const text = read(DEP);
  const blocks = [...text.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(blocks.length > 0, 'has command blocks');
  for (const b of blocks) {
    assert.doesNotMatch(b, /["'`]<(url|texte|id)>["'`]/, 'no raw page placeholder in quotes');
    assert.doesNotMatch(b, /\$\(.*<(url|texte|id)>/, 'no page placeholder in a substitution');
  }
  // inline commands too: no page placeholder in quotes next to a node/git/gh command
  assert.doesNotMatch(text, /(node|git|gh) [^\n`]*["']<(url|texte|id)>["']/);
  assert.ok(text.includes('jamais dans une commande'), 'the rule is written');
  assert.ok(text.includes('--file'), 'values go through files');
});

test('depannage.md: Fin sends the snapshot before the unlock, and every path ends in Fin', () => {
  const text = read(DEP);
  const fin = section(text, '## Fin');
  const snap = fin.indexOf('**Instantané**');
  const commit = fin.indexOf('**Commit et push');
  assert.ok(snap > 0 && commit > snap, 'snapshot before commit and unlock');
  assert.ok(fin.includes('un seul « Fin » par réveil') || fin.includes('Un seul « Fin » par réveil'), 'one Fin per wake');
  assert.ok(section(text, '## Annuler une correction').includes('**« Fin »**'), 'Annuler routes to Fin');
  assert.ok(section(text, '## Corriger du code').includes('**« Fin »**'), 'Corriger du code routes to Fin');
  assert.ok(section(text, '## Verrou et quota').includes('Sortie 1'), 'quota-take exit 1 handled');
  assert.ok(!text.includes('career-ops n\'est jamais modifié'), 'old wording gone');
});

// ---- final review fixes (2026-12-10) ----
test('F1: the page dépannage requests wait in a queue the session reads on every wake; routine step 10 checks it', () => {
  const routine = section(read('extensions/agents/README.md'), '## Routine quotidienne (non surveillée)');
  const step10 = routine.slice(routine.indexOf('\n10. '), routine.indexOf('**Rattrapage unique du tri**'));
  for (const s of ['`last_run.echecs` non vide), **ou** quand la file', 'node extensions/agents/corrections.mjs queue', 'data/depannage-a-faire.json',
    'Sans échec noté ni file en attente, aucun message']) assert.ok(step10.includes(s), `step 10 missing: ${s}`);
  const dep = read(DEP);
  const quand = section(dep, '## Quand');
  for (const s of ['data/depannage-a-faire.json', 'node extensions/agents/corrections.mjs queue', '**La file, à chaque réveil**', 'la routine à son étape 2']) {
    assert.ok(quand.includes(s), `Quand missing: ${s}`);
  }
  assert.ok(!quand.includes("Ces deux demandes n'écrivent rien"), 'the old « nothing written » wording is gone');
  assert.ok(section(dep, '## Fin').includes('corrections.mjs queue-done --request <request_id>'), 'Fin empties the queue');
  const wake = section(read(DOC), '## Au réveil');
  assert.ok(wake.includes('**À chaque réveil**') && wake.includes('node extensions/agents/corrections.mjs queue'), 'cap-session reads the queue on every wake');
  assert.ok(read('extensions/dashboard/README.md').includes('data/depannage-a-faire.json'), 'dashboard README names the queue');
});

test('F2: the dépannage « Fin » is inserted into cap-session « Fin de travail » on a page wake, nothing dropped', () => {
  const fin = section(read(DEP), '## Fin');
  assert.ok(!/remplace/i.test(read(DEP)), 'no « remplace » left in depannage.md');
  for (const s of ['**s\'insèrent** dans la « Fin de travail » de `cap-session.md`, qui garde toutes les siennes',
    'se fait **avant** son étape 2 (l\'instantané)', 'se fait **après** son étape 5 (verrou rendu et poussé)',
    '**Réveil par le message de la routine** (pas de fil de la page) : ces étapes forment la fin à elles seules']) {
    assert.ok(fin.includes(s), `Fin missing: ${s}`);
  }
  const cap = section(read(DOC), '## Fin de travail');
  assert.ok(!/remplace/i.test(cap), 'no « remplace » in Fin de travail');
  for (const s of ['**s\'insèrent** dans celles-ci, et aucune n\'est retirée', '**avant** l\'étape 2', '**après** l\'étape 5', 'Les étapes 1, 6 et 7 restent faites']) {
    assert.ok(cap.includes(s), `Fin de travail missing: ${s}`);
  }
});

test('F3 and M4: code fixes and undos are built in a separate worktree; the session checkout never changes branch, never pushes main', () => {
  const dep = read(DEP);
  const SWITCH = /git (?:-C \S+ )?(?:switch|checkout) [-\w<]/;
  assert.doesNotMatch(dep, SWITCH, 'no git switch / checkout command');
  assert.ok(!dep.includes('push origin main'), 'no direct push to main');
  const code = section(dep, '## Corriger du code');
  for (const s of ['**Le dépôt career-ops de la session ne change jamais de branche.**', 'jamais de `git switch` ni de `git checkout` dans ce dépôt',
    'git worktree add -b <branche> <arbre> origin/main', 'depannage-gate.mjs --repo <arbre>', '`git pull --ff-only`',
    'git worktree remove --force <arbre>', '**avant** « Fin »']) assert.ok(code.includes(s), `Corriger du code missing: ${s}`);
  const ann = section(dep, '## Annuler une correction');
  for (const s of ['claude/depannage-<AAAA-MM-JJ>-annule-<id court>', 'git worktree add -b <branche> <arbre> origin/main', 'git -C <arbre> revert --no-edit <sha>',
    '**Toutes les suites**', 'depannage-gate.mjs --repo <arbre> --base <base> --head <head>', 'repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash',
    '**la demande de fusion reste ouverte**, l\'entrée passe `bloquee`', 'git worktree remove --force <arbre>', 'Jamais de push sur `main`']) {
    assert.ok(ann.includes(s), `Annuler missing: ${s}`);
  }
});

test('F4, M1, M3: Markdown under extensions is protected; notification texts; quota after diagnosis; one entry per souci; the lock wording', () => {
  const dep = read(DEP);
  assert.ok(section(dep, '## Garde-fous de mise en service').includes('`extensions/**/*.md`'), 'Garde-fous names extensions/**/*.md');
  assert.ok(section(dep, '## Ce que le dépannage refuse').includes('un fichier Markdown sous `extensions/`'));
  assert.ok(section(dep, '## Fin').includes('Les textes de notification et le résumé ne reprennent jamais un texte d\'annonce ni d\'e-mail.'), 'M1');
  const vq = section(dep, '## Verrou et quota');
  for (const s of ['Il se prend **après le diagnostic**, et seulement quand une action va être faite', 'Un cas `exterieur` et un diagnostic seul (`routine_absente`) ne le prennent jamais',
    'le verrou est **déjà tenu**, pris à `cap-session.md` › « Au réveil », étape 7', 'règle des 90 minutes']) assert.ok(vq.includes(s), `Verrou et quota missing: ${s}`);
  assert.ok(!vq.includes('ne prend le verrou que pour'), 'old lock wording gone');
  assert.ok(section(dep, '## Fin').includes('**Une entrée par souci**'), 'one corrections entry per souci');
});

test('an unconfirmed candidate (asked by the candidate) goes to expert-cv-lettre with the aggregator instruction, and its own reply', () => {
  const body = section(read(DOC), '## Préparer, retoucher, réécrire');
  for (const s of ['`unconfirmed: true`', "vue seulement sur un site d'annonces", "ne disent pas que le poste a été trouvé sur le site de l'employeur",
    "« Dossier prêt (annonce non confirmée chez l'employeur) : {poste} chez {entreprise} »"]) {
    assert.ok(body.includes(s), `Préparer, retoucher, réécrire missing: ${s}`);
  }
  // the routine follows the same rule (README › « Routine quotidienne », step 6)
  const readme = read('extensions/agents/README.md');
  const step6 = readme.slice(readme.indexOf('6. **Expert CV et lettre**'), readme.indexOf('7. **Coach entretien**'));
  for (const s of ['`unconfirmed: true`', "vue seulement sur un site d'annonces", "ne disent pas que le poste a été trouvé sur le site de l'employeur"]) {
    assert.ok(step6.includes(s), `README step 6 missing: ${s}`);
  }
  // the dashboard README documents the request field and the snapshot field
  const dash = read('extensions/dashboard/README.md');
  assert.ok(dash.includes('`force_unconfirmed`'), 'dashboard README: the request field');
  assert.ok(dash.includes('`unconfirmed`'), 'dashboard README: the snapshot field');
  assert.ok(dash.includes("annonce non confirmée chez l'employeur : recharge la page, puis réessaie"), 'dashboard README: the refusal text');
  // the one-tap decision: no « Préparer quand même » button or question is documented any more
  for (const [name, text] of [['cap-session.md', read(DOC)], ['agents README', readme], ['dashboard README', dash]]) {
    assert.ok(!text.includes('Préparer quand même'), `${name} still mentions « Préparer quand même »`);
  }
});
