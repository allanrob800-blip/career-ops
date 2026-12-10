/*
 * CapWake: after a request is written, ping the Claude session by posting a comment on the artifact
 * (`comments.sendToClaude`), anchored on what the viewer tapped (`anchorFor`, asked at the gesture itself). Anything that stops it (no capability, no consent, no session, a refusal) is a normal
 * fallback: the request stays in the db and the morning routine picks it up. Never throws, never retries.
 */
(() => {
  'use strict';

  const STATUSES = ['available', 'writers_only', 'no_session', 'off'];
  const FIXED = 'Cap : nouvelle demande ';
  const results = new Map(); // request id -> promise of its outcome: one sendToClaude per request

  async function ns() {
    let claude = null;
    try { claude = globalThis.claude || null; } catch { /* absent */ }
    if (!claude) return null;
    try { return (await claude.use('comments')) || null; } catch { return null; }
  }

  async function status() {
    const c = await ns();
    if (!c || typeof c.canSendToClaude !== 'function') return 'none';
    try {
      const s = await c.canSendToClaude();
      return STATUSES.includes(s) ? s : 'off';
    } catch { return 'off'; }
  }

  const why = (e) => (e && (e.code || e.message)) ? String(e.code || e.message) : 'unknown';

  // At the viewer's gesture (called while the click is handled): the namespace, whether Claude can be woken, and the
  // anchor of `el` (the element tapped; the page itself only when it has already left the page). Resolves
  // {c, anchor} or {reason}; never rejects. Nothing is posted here: sendToClaude waits for the request to be written.
  function prepare(anchorEl) {
    const el = anchorEl instanceof Element && anchorEl.isConnected ? anchorEl : document.getElementById('main') || document.body;
    return (async () => {
      try {
        const c = await ns();
        if (!c) return { reason: 'none' };
        if (typeof c.canSendToClaude !== 'function' || typeof c.anchorFor !== 'function') return { reason: 'none' };
        let anchor; // asked now, at the gesture, alongside the status
        try { anchor = Promise.resolve(c.anchorFor(el)); } catch (e) { anchor = Promise.reject(e); }
        anchor.catch(() => {});
        let s;
        try { s = await c.canSendToClaude(); } catch { s = 'off'; }
        if (!STATUSES.includes(s)) s = 'off';
        if (s !== 'available') return { reason: s };
        return { c, anchor: await anchor };
      } catch (e) { return { reason: why(e) }; }
    })();
  }

  async function wake(id, early) {
    try {
      const p = await early;
      if (!p.c) return { id, woke: false, reason: p.reason };
      await p.c.sendToClaude({ anchor: p.anchor, text: FIXED + id });
      return { id, woke: true, reason: null };
    } catch (e) { return { id, woke: false, reason: why(e) }; }
  }

  // requestPromise: a CapData.request* promise resolving {id}; anchorEl: the element tapped. Call it from the click
  // handler, right after starting the request: the anchor is taken at the gesture, then the request is awaited, then
  // Claude is woken on it (one sendToClaude per request id). Always resolves; {id: null} when the request itself failed.
  function after(requestPromise, anchorEl) {
    const early = prepare(anchorEl);
    return (async () => {
      let id;
      try {
        const r = await requestPromise;
        id = r && typeof r.id === 'string' ? r.id : null;
      } catch (e) { return { id: null, woke: false, reason: why(e) }; }
      if (!id) return { id: null, woke: false, reason: 'no_id' };
      if (!results.has(id)) results.set(id, wake(id, early));
      return results.get(id);
    })();
  }

  globalThis.CapWake = { status, after };
})();
