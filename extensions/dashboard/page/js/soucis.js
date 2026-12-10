/*
 * CapSoucis: what keeps Cap from working well, for the banner of Aujourd'hui. Classic script, loaded before the screens.
 *
 *   CapSoucis.list(state, ctx, now) -> [{ gravite: 1 | 2 | 3, titre, action, repair }], the most serious first (1), then in
 *   the order below. Synchronous and pure: everything it reads is passed in.
 *     state: CapData's state ({ snapshot, pending, visit_previous, visit_previous_loaded });
 *     ctx:   { outlook: CapOutlook state, wake: CapWake.status() result, since?: an ISO date overriding visit_previous };
 *            a value not known yet (undefined) gives no souci;
 *     now:   ms since the epoch (or a Date).
 *
 * `repair` is what « Faire réparer » asks for: 'routine_echec', 'routine_absente', 'donnees_anciennes', else null.
 * A repairable souci that the Cap session already repaired (snapshot.corrections: same souci, etat en_service, `at` later
 * than the timestamp the souci comes from: routine.at for the routine soucis, generated_at for old data) keeps its title,
 * reads « Réparé, vérifié à la prochaine routine » and has no repair (nothing to ask again).
 * The soucis, in this order:
 *   - the routine ran this morning (Paris) and noted a failure (snapshot.routine.echecs), gravite 2;
 *   - the routine has not run today (Paris), one hour after its hour (snapshot.routine.heure), gravite 1;
 *   - the snapshot is older than 26 hours, gravite 1;
 *   - Outlook's calendar is unavailable or refused (not a passing error), gravite 3;
 *   - the page cannot wake Claude (ctx.wake other than 'available'), gravite 2;
 *   - a request refused since the visit stored before this page session (state.visit_previous, CapData; none stored:
 *     every refusal; not known yet: none, so nothing flickers in), gravite 2. Its action reads « {entreprise} : {raison} »,
 *     the reason in the page's words (CapUI.refusal), the company from the snapshot row (or the link's host).
 */
(() => {
  'use strict';
  const TZ = 'Europe/Paris';
  const STALE_MS = 26 * 3600 * 1000;
  const LATE_MIN = 60; // the routine counts as missed from its hour + 1 h
  const DEFAULT_HOUR = '07:00';
  const TITLES = {
    echec: 'La routine de ce matin a eu un souci',
    pasTourne: 'La routine n\'a pas tourné ce matin',
    vieux: 'Les données ont plus d\'un jour',
    outlook: 'Outlook n\'est pas connecté',
    reveil: 'Claude ne peut pas être réveillé depuis la page',
    refus: 'Une demande a été refusée',
  };
  const ACTIONS = {
    pasTourne: 'Vérifiez la tâche planifiée dans Claude.',
    vieux: 'Ouvrez une session career-ops pour les mettre à jour.',
    outlookAccord: 'Autorisez l\'accès à l\'agenda Outlook.',
    outlook: 'Ajoutez le connecteur Microsoft 365 dans claude.ai.',
    reveil: 'Vos demandes attendront la routine de demain matin.',
    refus: 'Raison non précisée.',
    echec: 'Étape non précisée.',
    repare: 'Réparé, vérifié à la prochaine routine',
  };
  // Outlook codes that mean « not connected » (refused, missing, to approve); the others are passing errors.
  const REFUSED = new Set(['needs_reauth', 'server_not_connected', 'selection_required', 'server_not_found', 'not_in_manifest',
    'blocked_by_policy', 'self_only', 'approval_required', 'consent_required', 'user_changed', 'not_granted',
    'capability_disabled', 'capability_removed']);

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const txt = (v) => (typeof v === 'string' ? v.trim() : '');
  const msOf = (v) => { if (typeof v !== 'string') return null; const t = Date.parse(v); return Number.isNaN(t) ? null : t; };
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const hmFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const minutesOf = (hhmm) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof hhmm === 'string' ? hhmm : ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

  // « Acme : dossier pas encore prêt »: the company of the request (its row, else the host of its link), then the
  // reason in the page's words; the reason alone when the company is unknown.
  function refusalAction(p, apps) {
    const UI = globalThis.CapUI;
    const app = Number.isInteger(p.ref) ? apps.find((a) => isObj(a) && a.num === p.ref) : null;
    const co = app ? (UI ? UI.companyLabel(app) : txt(app.company)) : (UI && UI.hostOf(p.url)) || '';
    if (!txt(p.reason) && !co) return ACTIONS.refus;
    const why = UI ? UI.refusal(p.reason) : txt(p.reason) || 'raison non précisée';
    return co ? `${co} : ${why}` : why;
  }

  function list(state, ctx, now) {
    const t = now instanceof Date ? now.getTime() : Number.isFinite(now) ? now : Date.now();
    const c = isObj(ctx) ? ctx : {};
    const snap = isObj(state) && isObj(state.snapshot) ? state.snapshot : null;
    const out = [];
    const add = (gravite, titre, action, repair = null) => out.push({ gravite, titre, action, repair });
    // A repair in service for `souci`, done after `since` (ms): the souci is shown as repaired, with nothing to ask.
    const fixes = snap && Array.isArray(snap.corrections) ? snap.corrections.filter(isObj) : [];
    const repaired = (souci, since) => since !== null && fixes.some((x) => x.souci === souci && x.etat === 'en_service' && (msOf(x.at) ?? -Infinity) > since);
    const addRepairable = (gravite, titre, action, repair, since) => (repaired(repair, since) ? add(gravite, titre, ACTIONS.repare) : add(gravite, titre, action, repair));
    const today = dayFmt.format(t);
    const [h, m] = hmFmt.format(t).split(':').map(Number);

    const r = snap && isObj(snap.routine) ? snap.routine : null; // an older snapshot has none: nothing to say
    if (r) {
      const at = msOf(r.at);
      const ranToday = at !== null && dayFmt.format(at) === today;
      const echecs = (Array.isArray(r.echecs) ? r.echecs : []).filter((e) => isObj(e) && (txt(e.cause) || txt(e.etape)));
      if (ranToday && echecs.length) addRepairable(2, TITLES.echec, txt(echecs[0].cause) || txt(echecs[0].etape) || ACTIONS.echec, 'routine_echec', at);
      const due = (minutesOf(r.heure) ?? minutesOf(DEFAULT_HOUR)) + LATE_MIN;
      if (!ranToday && h * 60 + m >= due) addRepairable(1, TITLES.pasTourne, ACTIONS.pasTourne, 'routine_absente', at);
    }

    const gen = snap ? msOf(snap.generated_at) : null;
    if (gen !== null && t - gen > STALE_MS) addRepairable(1, TITLES.vieux, ACTIONS.vieux, 'donnees_anciennes', gen);

    const o = isObj(c.outlook) ? c.outlook : null;
    const cal = o && (isObj(o.calendar) ? o.calendar : o);
    if (cal && (cal.status === 'unavailable' || (cal.status === 'error' && REFUSED.has(cal.code)))) {
      add(3, TITLES.outlook, cal.canAuthorize ? ACTIONS.outlookAccord : txt(cal.reason) || ACTIONS.outlook);
    }

    if (typeof c.wake === 'string' && c.wake !== 'available') add(2, TITLES.reveil, ACTIONS.reveil);

    const own = Object.hasOwn(c, 'since');
    const known = own || (isObj(state) && state.visit_previous_loaded === true);
    const since = msOf(own ? c.since : known && isObj(state.visit_previous) ? state.visit_previous.at : null);
    const refused = (known && isObj(state) && Array.isArray(state.pending) ? state.pending : [])
      .filter((p) => isObj(p) && p.state === 'rejected')
      .map((p) => ({ p, at: msOf(p.applied_at) }))
      .filter((x) => since === null || (x.at !== null && x.at > since))
      .sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
    const apps = snap && Array.isArray(snap.apps) ? snap.apps : [];
    for (const { p } of refused) add(2, TITLES.refus, refusalAction(p, apps));

    return out.map((s, i) => ({ s, i })).sort((a, b) => (a.s.gravite - b.s.gravite) || (a.i - b.i)).map((x) => x.s);
  }

  globalThis.CapSoucis = { list, TITLES };
})();
