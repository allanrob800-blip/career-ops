import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { classify, nonIdentityRequired, atsOf, runInspect } from '../envoi-inspect.mjs';

const page = (title, body, head = '') => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
const FORM = `<form action="/applications" method="post" enctype="multipart/form-data">
  <label for="p">Prénom *</label><input id="p" name="first_name" required>
  <label for="n">Nom *</label><input id="n" name="last_name" required>
  <label for="e">E-mail *</label><input id="e" type="email" name="email" required>
  <label for="t">Téléphone</label><input id="t" type="tel" name="phone">
  <label for="cv">CV *</label><input id="cv" type="file" name="cv" required>
  <label for="d">Disponibilité *</label><select id="d" name="dispo" required><option>Immédiate</option><option>Sous 3 mois</option></select>
  <fieldset><legend>Permis B *</legend><label><input type="radio" name="permis" value="o" required> Oui</label><label><input type="radio" name="permis" value="n"> Non</label></fieldset>
  <label for="m">Message</label><textarea id="m" name="message"></textarea>
  <button type="submit">Envoyer ma candidature</button>
</form>`;

const PAGES = {
  '/offre-simple': page('Commercial Exemple', '<h1>Commercial chez Exemple</h1><p>Description du poste.</p><a href="/postuler-simple">Postuler</a>'),
  '/postuler-simple': page('Candidature Exemple', FORM),
  '/offre-captcha': page('Offre Exemple', `<h1>Poste Exemple</h1>${FORM}`, '<script src="/recaptcha/api.js?render=exemple"></script>'),
  '/recaptcha/api.js': '/* empty */',
  '/offre-compte': page('Offre Exemple', '<h1>Poste Exemple</h1><a href="/connexion/candidat">Je postule</a>'),
  '/connexion/candidat': page('Connexion', '<h1>Connectez-vous pour postuler</h1><form action="/login" method="post"><label>E-mail <input type="email" name="email"></label><label>Mot de passe <input type="password" name="pw"></label><button type="submit">Se connecter</button></form><a href="/inscription">Créer un compte</a>'),
  '/offre-fermee': page('Offre Exemple', '<h1>Poste Exemple</h1><p>Cette offre n\'est plus disponible.</p>'),
};
const hits = [];

let server, base, dir, results;
const pw = (() => { try { return createRequire(import.meta.url)('playwright'); } catch { return null; } })();

before(async () => {
  server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const path = req.url.split('?')[0];
    const body = PAGES[path];
    if (body === undefined) { res.writeHead(404, { 'content-type': 'text/html' }); res.end(page('404', 'Introuvable')); return; }
    res.writeHead(200, { 'content-type': path.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'envoi-inspect-'));
  const urls = [
    { num: 1, status: 'Evaluated', url: `${base}/offre-simple` },
    { num: 2, status: 'Evaluated', url: `${base}/offre-captcha` },
    { num: 3, status: 'Evaluated', url: `${base}/offre-compte` },
    { num: 4, status: 'Evaluated', url: `${base}/offre-fermee` },
    { num: 5, status: 'Evaluated', url: `${base}/offre-disparue` },
  ];
  writeFileSync(join(dir, 'urls.json'), JSON.stringify(urls));
  if (pw) results = await runInspect({ inPath: join(dir, 'urls.json'), outDir: join(dir, 'out') });
});

after(() => { server?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const byNum = (n) => results.find((r) => r.num === n);

test('simple form reached through a « Postuler » link', { skip: !pw && 'playwright not installed' }, () => {
  const r = byNum(1);
  assert.equal(r.class, 'simple', r.reason);
  assert.equal(r.hops.length, 1);
  assert.equal(r.hops[0].text, 'Postuler');
  assert.equal(r.form.submit, 'Envoyer ma candidature');
  assert.equal(r.form_action_host, new URL(base).host);
  const labels = r.form.fields.map((f) => f.label);
  assert.ok(labels.includes('Prénom *') && labels.includes('CV *'), labels.join(', '));
  const permis = r.form.fields.find((f) => f.type === 'radio');
  assert.deepEqual(permis.options, ['Oui', 'Non']);
  assert.equal(permis.required, true);
  assert.deepEqual(r.non_identity_required.map((f) => f.label), ['Disponibilité', 'Permis B']);
  assert.ok(existsSync(join(dir, 'out', '1.png')));
});

test('reCAPTCHA script on the form page gives captcha', { skip: !pw && 'playwright not installed' }, () => {
  const r = byNum(2);
  assert.equal(r.class, 'captcha');
  assert.match(r.reason, /recaptcha/);
  assert.equal(r.hops.length, 0);
});

test('login wall gives compte_requis', { skip: !pw && 'playwright not installed' }, () => {
  assert.equal(byNum(3).class, 'compte_requis', byNum(3).reason);
});

test('closed wording and 404 give ferme', { skip: !pw && 'playwright not installed' }, () => {
  assert.equal(byNum(4).class, 'ferme');
  assert.equal(byNum(5).class, 'ferme');
  assert.equal(byNum(5).http_status, 404);
});

test('read-only: nothing was posted, outputs written', { skip: !pw && 'playwright not installed' }, () => {
  assert.deepEqual(hits.filter((h) => !h.startsWith('GET ')), []);
  const md = readFileSync(join(dir, 'out', 'result.md'), 'utf8');
  assert.match(md, /- simple: 1 \(1\)/);
  assert.match(md, /Disponibilité \[select: Immédiate \/ Sous 3 mois\]/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'out', 'result.json'), 'utf8')).length, 5);
});

test('classify order and helpers', () => {
  const o = { hops: [], captcha: [], form: { fields: [], submit: 'Envoyer', hasPassword: false } };
  assert.equal(classify({ ...o, error: 'navigation failed' }).cls, 'illisible');
  assert.equal(classify({ ...o, http_status: 410 }).cls, 'ferme');
  assert.equal(classify({ ...o, bot_wall: 'HTTP 403' }).cls, 'bloque');
  assert.equal(classify({ ...o, captcha: ['script recaptcha'] }).cls, 'captcha');
  assert.equal(classify({ ...o, login_wall: 'x', captcha: ['y'] }).cls, 'compte_requis');
  assert.equal(classify({ ...o, form: { ...o.form, submit: null } }).cls, 'illisible');
  assert.equal(classify(o).cls, 'simple');
  assert.equal(classify({ ...o, listing: 'listing page /offres (12 job links)' }).cls, 'pas_une_offre');
  assert.equal(classify({ ...o, form: null, wall_requests: ['ct.captcha-delivery.com'] }).cls, 'bloque');
  assert.equal(classify({ ...o, form: null, refused_submit: 'Je postule' }).cls, 'illisible');
  assert.equal(classify({ ...o, form: null }).cls, 'illisible');
  assert.deepEqual(nonIdentityRequired([
    { label: 'Nom complet *', type: 'text', required: true },
    { label: 'Adresse e-mail', type: 'email', required: true },
    { label: 'Lettre de motivation', type: 'file', required: true },
    { label: 'Votre message *', type: 'textarea', required: true },
    { label: "J'accepte la politique de confidentialité *", type: 'checkbox', required: true, options: ["J'accepte"] },
    { label: 'Ville', type: 'text', required: false },
  ]).map((f) => f.label), ["J'accepte la politique de confidentialité"]);
  assert.equal(atsOf([null, 'careers.exemple.teamtailor.com']), 'Teamtailor');
  assert.equal(atsOf(['exemple.fr']), null);
});
