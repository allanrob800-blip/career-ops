/*
 * CapWake: after a request is written, ping the Claude session by posting a comment on the artifact
 * (`comments.sendToClaude`). Anything that stops it (no capability, no consent, no session, a refusal) is a normal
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

  async function wake(id, anchorEl) {
    try {
      const c = await ns();
      if (!c) return { id, woke: false, reason: 'none' };
      const s = await status();
      if (s !== 'available') return { id, woke: false, reason: s };
      // the element may have left the page meanwhile (a repaint): the comment then anchors on the page itself
      const el = anchorEl instanceof Element && anchorEl.isConnected ? anchorEl : document.getElementById('main') || document.body;
      const anchor = await c.anchorFor(el);
      await c.sendToClaude({ anchor, text: FIXED + id });
      return { id, woke: true, reason: null };
    } catch (e) { return { id, woke: false, reason: why(e) }; }
  }

  // requestPromise: a CapData.request* promise resolving {id}. Always resolves; {id: null} when the request itself failed.
  async function after(requestPromise, anchorEl) {
    let id;
    try {
      const r = await requestPromise;
      id = r && typeof r.id === 'string' ? r.id : null;
    } catch (e) { return { id: null, woke: false, reason: why(e) }; }
    if (!id) return { id: null, woke: false, reason: 'no_id' };
    if (!results.has(id)) results.set(id, wake(id, anchorEl));
    return results.get(id);
  }

  globalThis.CapWake = { status, after };
})();
