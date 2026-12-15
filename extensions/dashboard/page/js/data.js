/*
 * CapData: the page's data layer over the artifact `db` namespace (runtime contract 0.2.99).
 * One listener per query (snapshot / requests / handled collections, settings/prefs and settings/visite docs),
 * generation-safe snapshot assembly, change requests, preferences, handled messages.
 * Everything read from the db is untrusted data: this file never builds markup.
 */
(() => {
  'use strict';

  const DEFAULT_PREFS = Object.freeze({ weekly_goal: 3, accent: 'bleu', reduced_motion: false });
  const GOAL_MIN = 1, GOAL_MAX = 10; // the settings screen's range
  const STATUSES = ['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP'];
  const CONTROL = /[\u0000-\u001F\u007F]/;
  const LOADING_MS = 10000;
  const RECENT_MS = 7 * 86400000;

  let onChange = null;
  let db = null;
  let started = false;
  let readyResolve;
  let ready = new Promise((r) => { readyResolve = r; });
  let timer = null;
  let ceiling = null; // the 10 s loading ceiling, independent of listener deliveries
  let ceilingPassed = false;
  const unsubs = [];

  // raw listener results
  let snapDocs = null; // Map id -> body, null until the first delivery
  let snapLive = false; // a delivery with fromCache:false (or an error) has been seen
  let reqDocs = new Map();
  let handledBodies = new Map();
  let prefsBody = null;
  let kept = null; // last complete, generation-consistent Snapshot
  let failed = false; // terminal listener error / timeout with nothing to show
  let prefsCur = null; // last known prefs (listener or own write)
  let prefsSeen = false; // the prefs listener has delivered: `prefs` is the stored value, not a default
  let visitCur = null; // the last visit recorded ({at}), or null
  let visitSeen = false; // the visit listener has delivered (or failed): `visit` is the stored value
  // The visit stored before this page session: the first value the listener delivers, kept as is afterwards (this
  // page's saveVisit and later deliveries change `visit`, never this). The reference of « since the last visit ».
  let visitPrev = null;
  let visitPrevSeen = false;

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (typeof v === 'string' ? v : null);
  // An ISO date-time (what saveVisit writes and the morning screen compares), else null.
  const isoAt = (v) => (typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
  const normVisit = (body) => (isObj(body) && isoAt(body.at) ? { at: body.at } : null);

  function normPrefs(body) {
    const out = { ...DEFAULT_PREFS };
    if (isObj(body)) {
      if (Number.isInteger(body.weekly_goal)) out.weekly_goal = Math.min(GOAL_MAX, Math.max(GOAL_MIN, body.weekly_goal));
      if (typeof body.accent === 'string' && body.accent && body.accent.length <= 32) out.accent = body.accent;
      if (typeof body.reduced_motion === 'boolean') out.reduced_motion = body.reduced_motion;
    }
    return out;
  }

  // Returns a complete Snapshot for the meta currently stored, or null while parts are missing/mixed.
  function assemble() {
    const meta = snapDocs && snapDocs.get('meta');
    if (!isObj(meta) || !Array.isArray(meta.parts) || meta.generation == null) return null;
    const out = { apps: [], offers: [], reports: [], proposals: [], ecartees_triage: [], analyses: [] };
    for (const path of meta.parts) {
      if (typeof path !== 'string') return null;
      const id = path.split('/')[1];
      const kind = id ? id.split('-')[0] : ''; // <kind>-<genId>-<n> (or the older <kind>-<n>)
      // a kind this page does not know (written by a newer export) is skipped, never a blank page
      if (!Object.hasOwn(out, kind)) continue;
      const part = snapDocs.get(id);
      if (!isObj(part) || part.generation !== meta.generation || !Array.isArray(part.items)) return null;
      out[kind] = out[kind].concat(part.items);
    }
    const { parts, ...rest } = meta;
    return { ...rest, ...out };
  }

  function pendingList() {
    const now = Date.now();
    const list = [];
    for (const [id, b] of reqDocs) {
      if (!isObj(b)) continue;
      const state = str(b.state) || 'pending';
      if (state !== 'pending') {
        const t = Date.parse(str(b.applied_at) || str(b.created_at) || '');
        if (!(now - t <= RECENT_MS)) continue;
      }
      list.push({
        id, type: str(b.type), ref: Number.isInteger(b.ref) ? b.ref : null,
        to_status: str(b.to_status), note: str(b.note), url: str(b.url), created_at: str(b.created_at),
        // kit: key and value; why / retouche: text (the sheet shows what was sent until the next sync)
        key: str(b.key), value: str(b.value), text: str(b.text),
        state, reason: str(b.reason), applied_at: str(b.applied_at),
      });
    }
    return list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }

  function currentState() {
    const cand = assemble();
    if (cand && (!kept || kept.generation !== cand.generation)) kept = cand;
    const meta = snapDocs && snapDocs.get('meta');
    let status;
    if (kept) status = 'ok';
    else if (failed) status = 'unavailable';
    else if (snapLive && snapDocs && !snapDocs.has('meta')) status = 'empty';
    // a meta whose parts never all arrived (a sync cut short): say so rather than load forever
    else if (ceilingPassed && isObj(meta)) status = 'incomplete';
    else status = 'loading';
    return {
      status, snapshot: kept, pending: pendingList(), prefs: { ...(prefsCur || DEFAULT_PREFS) },
      // what the stored meta alone tells (Outlook can start from its companies when no snapshot is complete)
      meta: isObj(meta) ? { generated_at: str(meta.generated_at), companies: Array.isArray(meta.companies) ? meta.companies : [] } : null,
      prefs_loaded: prefsSeen || failed,
      // the last visit recorded (settings/visite, this page's own write included); visit_loaded once it is known
      visit: visitCur ? { ...visitCur } : null,
      visit_loaded: visitSeen || failed,
      // the visit stored before this page session opened (« since the last visit »); visit_previous_loaded once known
      visit_previous: visitPrev ? { ...visitPrev } : null,
      visit_previous_loaded: visitPrevSeen || failed,
      synced_at: kept ? str(kept.generated_at) : null,
      stale: failed && !!kept,
    };
  }

  function emit() {
    if (!onChange) return;
    try { onChange(currentState()); } catch (e) { console.error('CapData onChange failed', e); }
  }

  function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }

  function listen(label, subscribe, onNext, retried) {
    try {
      const un = subscribe((snap) => {
        try { onNext(snap); } catch (e) { console.error(`CapData ${label} handler failed`, e); }
        emit();
      }, (err) => {
        if (!retried && err && err.code === 'unavailable') {
          // one retry after a short random delay (contract: retry `unavailable` once)
          setTimeout(() => listen(label, subscribe, onNext, true), 300 + Math.random() * 700);
          return;
        }
        if (label === 'snapshot') { snapLive = true; clearTimer(); }
        failed = true;
        emit();
      });
      if (typeof un === 'function') unsubs.push(un);
    } catch (e) {
      console.error(`CapData ${label} subscribe failed`, e);
      failed = true;
    }
  }

  function bodies(qs) {
    const m = new Map();
    for (const d of qs.docs) m.set(d.id, d.data());
    return m;
  }

  function begin() {
    listen('snapshot', (n, e) => db.collection('snapshot').onSnapshot(n, e), (qs) => {
      snapDocs = bodies(qs);
      if (!qs.metadata || !qs.metadata.fromCache) { snapLive = true; failed = false; clearTimer(); }
    });
    listen('requests', (n, e) => db.collection('requests').onSnapshot(n, e), (qs) => { reqDocs = bodies(qs); for (const id of reqDocs.keys()) ownReqs.delete(id); });
    listen('handled', (n, e) => db.collection('handled').onSnapshot(n, e), (qs) => { handledBodies = bodies(qs); });
    listen('prefs', (n, e) => db.doc('settings/prefs').onSnapshot(n, e), (s) => { prefsBody = s.exists ? s.data() : null; prefsCur = normPrefs(prefsBody); prefsSeen = true; });
    listen('visit', (n, e) => db.doc('settings/visite').onSnapshot(n, e), (s) => {
      visitCur = normVisit(s.exists ? s.data() : null);
      visitSeen = true;
      if (!visitPrevSeen) { visitPrev = visitCur; visitPrevSeen = true; }
    });
  }

  function start(cb) {
    onChange = typeof cb === 'function' ? cb : null;
    if (started) { emit(); return; }
    started = true;
    emit();
    timer = setTimeout(() => { timer = null; if (!snapLive) { failed = true; emit(); } }, LOADING_MS);
    ceiling = setTimeout(() => { ceiling = null; ceilingPassed = true; emit(); }, LOADING_MS);
    (async () => {
      let claude = null;
      try { claude = globalThis.claude || null; } catch { /* absent */ }
      try { db = claude ? await claude.use('db') : null; } catch { db = null; }
      readyResolve(db);
      if (!db) { clearTimer(); failed = true; emit(); return; }
      begin();
    })();
  }

  // ---- writes: one at a time per document path ----
  const chains = new Map();
  function serial(path, task) {
    const prev = chains.get(path) || Promise.resolve();
    const run = prev.then(task, task);
    const tail = run.catch(() => {});
    chains.set(path, tail);
    tail.then(() => { if (chains.get(path) === tail) chains.delete(path); });
    return run;
  }

  async function getDb() {
    const d = await ready;
    if (!d) throw new Error('Base de données indisponible');
    return d;
  }

  async function writeWithRetry(fn) {
    try { return await fn(); } catch (e) {
      if (e && e.code === 'unavailable') {
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
        return fn();
      }
      throw e;
    }
  }

  // Requests written by this page that the listener may not have delivered yet (id -> body).
  const ownReqs = new Map();

  // created_at of a request written by this page: strictly later than the previous one, even in the same
  // millisecond (expectedStatus reads the latest pending status request by created_at; a tie would fall to the
  // random request ids).
  let lastStamp = 0;
  function stamp() {
    const now = Date.now();
    lastStamp = now > lastStamp ? now : lastStamp + 1;
    return new Date(lastStamp).toISOString();
  }

  async function writeRequest(d, body) {
    const id = crypto.randomUUID();
    ownReqs.set(id, body);
    try { await serial(`requests/${id}`, () => writeWithRetry(() => d.collection('requests').doc(id).set(body))); }
    catch (e) { ownReqs.delete(id); throw e; }
    return { id };
  }

  // The status the row will have once Claude applies what is already asked: the target of its latest
  // still-pending status request, else its status in the snapshot. null when the row is unknown.
  function expectedStatus(ref) {
    let best = null;
    const seen = new Set();
    const consider = (id, b) => {
      if (seen.has(id)) return;
      seen.add(id);
      if (!isObj(b) || b.state !== 'pending' || b.type !== 'status' || b.ref !== ref || !STATUSES.includes(b.to_status)) return;
      const t = str(b.created_at) || '';
      if (!best || t > best.t || (t === best.t && id > best.id)) best = { t, id, to: b.to_status };
    };
    for (const [id, b] of reqDocs) consider(id, b);
    for (const [id, b] of ownReqs) consider(id, b);
    if (best) return best.to;
    const snap = kept || assemble();
    const app = snap && Array.isArray(snap.apps) ? snap.apps.find((a) => isObj(a) && a.num === ref) : null;
    return app && STATUSES.includes(app.status) ? app.status : null;
  }

  function checkRef(ref) {
    if (!Number.isInteger(ref) || ref < 1) throw new Error('Référence de candidature invalide');
  }

  // from_status is read and the request written one at a time, so a second request chains on the first.
  function requestStatus(ref, to_status) {
    try {
      checkRef(ref);
      if (!STATUSES.includes(to_status)) throw new Error('Statut inconnu');
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial('requests:status', async () => {
      const from_status = expectedStatus(ref);
      if (!from_status) throw new Error('Candidature introuvable dans les données synchronisées');
      const dup = recentPending((b) => b.type === 'status' && b.ref === ref, (b) => b.to_status === to_status);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'status', ref, from_status, to_status, created_at: stamp(), state: 'pending' });
    }));
  }

  // Text typed in a request field, as one line: a Return (any whitespace run) is one space, edges trimmed, 1 to 500
  // characters, no control character. Throws with `what` (« Note », « Texte ») in the message.
  function oneLine(raw, what) {
    if (typeof raw !== 'string') throw new Error(`${what} vide`);
    const t = raw.replace(/\s+/g, ' ').trim();
    if (!t) throw new Error(`${what} vide`);
    if (t.length > 500) throw new Error(`${what} trop longue (500 caractères maximum)`);
    if (CONTROL.test(t)) throw new Error(`${what} : caractères de contrôle interdits`);
    return t;
  }

  function requestNote(ref, raw) {
    let note;
    try {
      checkRef(ref);
      note = oneLine(raw, 'Note'); // a Return in the field is a space in the tracker's one-line cell
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:note:${ref}`, async () => {
      const dup = recentPending((b) => b.type === 'note' && b.ref === ref, (b) => b.note === note);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'note', ref, note, created_at: stamp(), state: 'pending' });
    }));
  }

  // why (« Pourquoi cette entreprise ? ») and retouche texts go to the dossier store, which refuses a line break.
  function requestText(type, ref, raw) {
    let text;
    try {
      checkRef(ref);
      text = oneLine(raw, 'Réponse');
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:${type}:${ref}`, async () => {
      const dup = recentPending((b) => b.type === type && b.ref === ref, (b) => b.text === text);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type, ref, text, created_at: stamp(), state: 'pending' });
    }));
  }
  const requestWhy = (ref, raw) => requestText('why', ref, raw);
  const requestRetouche = (ref, raw) => requestText('retouche', ref, raw);

  // « Valider pour envoi » (valider) and « Annuler la validation » (devalider): no text; Claude sets or clears the
  // dossier's validated_at. valider carries the prepared_at of the dossier shown on the page: Claude refuses it when
  // the dossier is not ready or was prepared again since.
  function requestValidate(ref, prepared_at) {
    try {
      checkRef(ref);
      if (typeof prepared_at !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(prepared_at) || Number.isNaN(Date.parse(prepared_at))) throw new Error('Dossier sans date de préparation');
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:valider:${ref}`, async () => {
      const dup = recentPending((b) => (b.type === 'valider' || b.type === 'devalider') && b.ref === ref, (b) => b.type === 'valider' && b.prepared_at === prepared_at);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'valider', ref, prepared_at, created_at: stamp(), state: 'pending' });
    }));
  }
  function requestUnvalidate(ref) {
    try { checkRef(ref); } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:valider:${ref}`, async () => {
      const dup = recentPending((b) => (b.type === 'valider' || b.type === 'devalider') && b.ref === ref, (b) => b.type === 'devalider');
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'devalider', ref, created_at: stamp(), state: 'pending' });
    }));
  }

  // « J'ai contacté » (contacte), « Préparer le dossier » (preparer), « J'ai relancé » (relance): no text, only the ref.
  // Claude refuses the ones that cannot apply (no contact, a row not sent) and says why in the request.
  // extra: fields added to the body (« Préparer quand même »: force_unconfirmed); spread first, so it never replaces
  // type, ref, created_at or state. The dedupe does not look at it.
  const noTextRequest = (type) => (ref, extra) => {
    try { checkRef(ref); } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:${type}:${ref}`, async () => {
      const dup = recentPending((b) => b.type === type && b.ref === ref);
      if (dup) return { id: dup.id };
      return writeRequest(d, { ...extra, type, ref, created_at: stamp(), state: 'pending' });
    }));
  };
  // contacte and relance take the ref only: a second argument is dropped.
  const contactedRequest = noTextRequest('contacte');
  const requestContacted = (ref) => contactedRequest(ref);
  // opts.force === true (« Préparer quand même »: an offer seen only on an aggregator, prepared on the candidate's word)
  // adds force_unconfirmed: true; anything else writes the plain request.
  const prepareRequest = noTextRequest('preparer');
  const requestPrepare = (ref, opts) => prepareRequest(ref, isObj(opts) && opts.force === true ? { force_unconfirmed: true } : undefined);
  const relanceRequest = noTextRequest('relance');
  const requestRelance = (ref) => relanceRequest(ref);

  // The latest still-pending request of a row among the given types, this page's own included: {at, type}, or null.
  function latestPending(ref, types) {
    let best = null;
    const seen = new Set();
    const consider = (id, b) => {
      if (seen.has(id)) return;
      seen.add(id);
      if (!isObj(b) || b.state !== 'pending' || !types.includes(b.type) || b.ref !== ref) return;
      const t = str(b.created_at) || '';
      if (!best || t > best.at || (t === best.at && id > best.id)) best = { at: t, id, type: b.type };
    };
    for (const [id, b] of reqDocs) consider(id, b);
    for (const [id, b] of ownReqs) consider(id, b);
    return best;
  }

  // The latest still-pending valider / devalider request of a row: 'valider' (with its created_at), 'devalider',
  // or null when nothing is asked.
  function pendingValidation(ref) {
    const best = latestPending(ref, ['valider', 'devalider']);
    return best ? { type: best.type, at: best.at } : null;
  }

  // The latest still-pending request of this type for a row ({at, id}), or null.
  function pendingOf(ref, type) {
    const best = typeof type === 'string' ? latestPending(ref, [type]) : null;
    return best ? { at: best.at, id: best.id } : null;
  }

  // ---- sort requests: « Remettre » / « Écarter » an evaluated offer (ref), « Remettre » a posting set aside at triage (url) ----
  // One request at a time per target: a second call while one is being written waits for it; a call whose verdict is
  // already the target's latest pending request writes nothing (two close clicks give one request, the latest wins).
  const SORT_TYPES = ['remettre', 'ecarter'];
  const DEDUP_MS = 60000; // a same-target request still pending and this recent is reused, not written again
  const URL_MAX = 500;
  function latestSort(match) {
    let best = null;
    const seen = new Set();
    const consider = (id, b) => {
      if (seen.has(id)) return;
      seen.add(id);
      if (!isObj(b) || b.state !== 'pending' || !match(b)) return;
      const t = str(b.created_at) || '';
      if (!best || t > best.at || (t === best.at && id > best.id)) best = { at: t, id, type: b.type, body: b };
    };
    for (const [id, b] of reqDocs) consider(id, b);
    for (const [id, b] of ownReqs) consider(id, b);
    return best;
  }
  function sortRequest(type, ref) {
    try { checkRef(ref); } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`requests:sort:${ref}`, async () => {
      const last = latestSort((b) => SORT_TYPES.includes(b.type) && b.ref === ref);
      if (last && last.type === type) return { id: last.id };
      return writeRequest(d, { type, ref, created_at: stamp(), state: 'pending' });
    }));
  }
  const requestRemettre = (ref) => sortRequest('remettre', ref);
  const requestEcarter = (ref) => sortRequest('ecarter', ref);
  // The same checks as apply-requests' validate: https, at most 500 characters, no control character, space or |.
  function checkUrl(url) {
    let ok = typeof url === 'string' && url.length <= URL_MAX && !CONTROL.test(url) && !/[\s|]/.test(url);
    if (ok) { try { const u = new URL(url); ok = u.protocol === 'https:' && !!u.hostname; } catch { ok = false; } }
    if (!ok) throw new Error('Adresse d\'offre invalide');
  }
  function requestRemettreUrl(url) {
    try { checkUrl(url); } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:remettre_url:${url}`, async () => {
      const last = latestSort((b) => b.type === 'remettre_url' && b.url === url);
      if (last) return { id: last.id };
      return writeRequest(d, { type: 'remettre_url', url, created_at: stamp(), state: 'pending' });
    }));
  }

  // The latest still-pending request matching, created in the last 60 s ({id}), or null.
  // `same(body)` also has to hold for the LATEST pending request matching, so a different request in between
  // (valider, devalider, valider) is still written.
  function recentPending(match, same) {
    const last = latestSort(match);
    if (!last || (same && !same(last.body))) return null;
    const t = Date.parse(last.at);
    return Date.now() - t <= DEDUP_MS ? last : null;
  }

  // « Analyser » an offer link (url, and optionally the pasted text of the posting): the same checks as apply-requests.
  const TEXT_MAX = 20000;
  function requestAnalyse(url, text) {
    let body;
    try {
      checkUrl(url);
      body = { type: 'analyser', url };
      if (text !== undefined && text !== null && !(typeof text === 'string' && !text.trim())) {
        if (typeof text !== 'string') throw new Error('Texte invalide');
        if (text.length > TEXT_MAX) throw new Error('Texte trop long (20 000 caractères maximum)');
        if (/[\u0000-\u0008\u000B-\u001F\u007F]/.test(text)) throw new Error('Texte : caractères de contrôle interdits');
        body.text = text;
      }
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:analyser:${url}`, async () => {
      const dup = recentPending((b) => b.type === 'analyser' && b.url === url, (b) => b.text === body.text);
      if (dup) return { id: dup.id };
      return writeRequest(d, { ...body, created_at: stamp(), state: 'pending' });
    }));
  }

  // A kit value (notice, salary_sentence, mobility) the candidate confirmed: one line, 1 to 300 characters.
  const KIT_KEYS = ['notice', 'salary_sentence', 'mobility'];
  function requestKit(key, value) {
    try {
      if (!KIT_KEYS.includes(key)) throw new Error('Champ inconnu');
      if (typeof value !== 'string' || !value.trim()) throw new Error('Valeur vide');
      if (value.length > 300) throw new Error('Valeur trop longue (300 caractères maximum)');
      if (CONTROL.test(value)) throw new Error('Valeur : une seule ligne, sans caractères de contrôle');
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial(`wake:kit:${key}`, async () => {
      const dup = recentPending((b) => b.type === 'kit' && b.key === key, (b) => b.value === value);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'kit', key, value, created_at: stamp(), state: 'pending' });
    }));
  }

  // « Faire réparer » (a known souci) and « Annuler » (a code correction): the same checks as apply-requests, one pending
  // request per target, a repeat within 60 s reuses it.
  const SOUCIS = ['routine_echec', 'routine_absente', 'donnees_anciennes'];
  function requestDepanner(souci) {
    if (typeof souci !== 'string' || !SOUCIS.includes(souci)) return Promise.reject(new Error('Souci inconnu'));
    return getDb().then((d) => serial(`wake:depanner:${souci}`, async () => {
      const dup = recentPending((b) => b.type === 'depanner' && b.souci === souci);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'depanner', souci, created_at: stamp(), state: 'pending' });
    }));
  }
  function requestAnnulerCorrection(id) {
    if (typeof id !== 'string' || !/^c-[a-z0-9-]{8,32}$/.test(id)) return Promise.reject(new Error('Réparation inconnue'));
    return getDb().then((d) => serial(`wake:annuler_correction:${id}`, async () => {
      const dup = recentPending((b) => b.type === 'annuler_correction' && b.id === id);
      if (dup) return { id: dup.id };
      return writeRequest(d, { type: 'annuler_correction', id, created_at: stamp(), state: 'pending' });
    }));
  }

  // Records a visit: settings/visite = {at} (Aujourd'hui, once per page session). A write before the stored visit is
  // known fixes visit_previous to what is known then (null).
  function saveVisit(at) {
    if (!isoAt(at)) return Promise.reject(new Error('Date de visite invalide'));
    return getDb().then((d) => serial('settings/visite', async () => {
      if (!visitPrevSeen) { visitPrev = visitCur; visitPrevSeen = true; }
      await writeWithRetry(() => d.doc('settings/visite').set({ at }));
      visitCur = { at };
      emit();
    }));
  }

  function savePrefs(partial) {
    try {
      if (!isObj(partial)) throw new Error('Préférences invalides');
      for (const [k, v] of Object.entries(partial)) {
        if (k === 'weekly_goal') { if (!Number.isInteger(v) || v < GOAL_MIN || v > GOAL_MAX) throw new Error('Objectif hebdomadaire invalide'); }
        else if (k === 'accent') { if (typeof v !== 'string' || !v || v.length > 32 || CONTROL.test(v)) throw new Error('Accent invalide'); }
        else if (k === 'reduced_motion') { if (typeof v !== 'boolean') throw new Error('Mouvement réduit invalide'); }
        else throw new Error(`Préférence inconnue : ${k}`);
      }
    } catch (e) { return Promise.reject(e); }
    return getDb().then((d) => serial('settings/prefs', async () => {
      let base = prefsCur;
      if (!base) { // no listener delivery yet: read the stored doc rather than assume defaults
        const snap = await d.doc('settings/prefs').get();
        base = normPrefs(snap.exists ? snap.data() : null);
        prefsBody = snap.exists ? snap.data() : null;
      }
      const merged = { ...base, ...partial };
      if (prefsBody && JSON.stringify(prefsBody) === JSON.stringify(merged)) return; // no real change
      await writeWithRetry(() => d.doc('settings/prefs').set(merged));
      prefsCur = merged;
    }));
  }

  // handled/ doc ids: chars outside [A-Za-z0-9_-] become ~ + 2-digit hex of each UTF-8 byte.
  function encodeSeg(id) {
    const enc = new TextEncoder();
    let out = '';
    for (const ch of String(id)) {
      if (/[A-Za-z0-9_-]/.test(ch)) out += ch;
      else for (const b of enc.encode(ch)) out += '~' + b.toString(16).padStart(2, '0');
    }
    if (out.length <= 200) return out;
    let h = 0x811c9dc5; // FNV-1a over the full encoded id
    for (let i = 0; i < out.length; i++) { h ^= out.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return out.slice(0, 150) + '~' + h.toString(16).padStart(8, '0');
  }

  function markHandled(messageId) {
    if (typeof messageId !== 'string' || !messageId || messageId.length > 1000 || CONTROL.test(messageId)) return Promise.reject(new Error('Identifiant de message invalide'));
    return getDb().then((d) => {
      const path = `handled/${encodeSeg(messageId)}`;
      return serial(path, async () => {
        if (handledIds().has(messageId)) return;
        await writeWithRetry(() => d.doc(path).set({ message_id: messageId, at: new Date().toISOString() }));
      });
    });
  }

  function handledIds() {
    const s = new Set();
    for (const b of handledBodies.values()) if (isObj(b) && typeof b.message_id === 'string') s.add(b.message_id);
    return s;
  }

  function stop() {
    clearTimer();
    if (ceiling) { clearTimeout(ceiling); ceiling = null; }
    unsubs.splice(0).forEach((u) => { try { u(); } catch { /* ignore */ } });
    onChange = null;
  }

  globalThis.CapData = { start, stop, getState: currentState, requestStatus, requestNote, requestWhy, requestRetouche,
    requestAnalyse, requestKit, requestDepanner, requestAnnulerCorrection, requestValidate, requestUnvalidate, requestContacted, requestPrepare, requestRelance, requestRemettre, requestEcarter, requestRemettreUrl,
    pendingValidation, pendingOf, expectedStatus, savePrefs, saveVisit, markHandled, handledIds, encodeSeg, STATUSES };
})();
