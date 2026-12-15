// Local test pages of the sender (fixtures/envoi/*.html), served by node:http on 127.0.0.1. No test reaches the open
// network: a second server on another port plays « the other host ».
//   startFixtureServer() -> {base, hits, bodies, setVariant(name), close}
//     hits: « METHOD /path » per request; bodies: {method, path, type, body} per request that is not GET or HEAD.
//     setVariant(name): /<page>.html is served from <page>.<name>.html when that file exists; null goes back.
//     POST /applications and /candidature answer with a 303 to their thank-you page; another POST answers {ok: true}.
//   startOtherHost() -> {base, hits, close}: answers every request with 204 and CORS open.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'envoi');

// Paths a test page posts to, and where the server sends the browser next.
const POST_REDIRECTS = {
  '/applications': '/teamtailor-merci.html',
  '/candidature': '/generique-merci.html',
};
// Paths whose last segment matters to the reader (a listing page is recognised by its URL).
const ALIASES = { '/offres': 'liste.html' };
const RECAPTCHA_JS = 'window.grecaptcha = { ready(f) { f(); }, execute() { return Promise.resolve("jeton-exemple"); } };\n';
const NOT_FOUND = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Page introuvable</title></head><body><h1>Page introuvable</h1></body></html>';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}
const closer = (server) => () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });

export async function startFixtureServer() {
  const hits = [];
  const bodies = [];
  let variant = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const path = req.url.split('?')[0];
      hits.push(`${req.method} ${path}`);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        bodies.push({ method: req.method, path, type: req.headers['content-type'] || '', body: Buffer.concat(chunks).toString('utf8') });
        const to = POST_REDIRECTS[path];
        if (to) { res.writeHead(303, { location: to }); res.end(); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      if (path.startsWith('/recaptcha/')) {
        // api.js defines window.grecaptcha; any other captcha script leaves no trace in the page.
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(path === '/recaptcha/api.js' ? RECAPTCHA_JS : '/* vide */\n');
        return;
      }
      const name = ALIASES[path] || (/^\/[a-z0-9-]+\.html$/.test(path) ? path.slice(1) : null);
      const file = name && [variant && name.replace(/\.html$/, `.${variant}.html`), name].filter(Boolean).map((f) => join(FIXTURES, f)).find((f) => existsSync(f));
      if (!file) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); res.end(NOT_FOUND); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(readFileSync(file));
    });
  });
  const base = await listen(server);
  return {
    base,
    hits,
    bodies,
    setVariant(name) {
      if (name !== null && !/^[a-z0-9-]+$/.test(String(name))) throw new Error('variant must be [a-z0-9-]+ or null');
      variant = name;
    },
    close: closer(server),
  };
}

export async function startOtherHost() {
  const hits = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      hits.push(`${req.method} ${req.url.split('?')[0]}`);
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PUT', 'access-control-allow-headers': '*' });
      res.end();
    });
  });
  const base = await listen(server);
  return { base, hits, close: closer(server) };
}
