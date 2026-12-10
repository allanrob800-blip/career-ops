// Last guard for snapshot/meta (ruling R9's twin): while meta is over the part limit, the parts of it that grow with the
// data are trimmed, each with a warning, in this order, before toDocs would throw:
//   1. the follow-up texts (up to 1500 characters each), largest first; the follow-up itself stays listed;
//   2. the repairs (snapshot.corrections), oldest first, down to the newest one (the banner of Aujourd'hui reads it);
//   3. the resume and cause of the repair left, shortened to SHORT characters (souci is kept: the banner matches on it).
// Runs after fitApps, since the parts meta lists depend on the apps. Changes `snapshot` in place and returns it.
import { metaFits } from './chunk.mjs';

export const SHORT = 80;
const cut = (s) => (typeof s === 'string' && [...s].length > SHORT ? `${[...s].slice(0, SHORT - 1).join('')}…` : s);
const timeOf = (c) => { const t = Date.parse(c && c.at); return Number.isNaN(t) ? -Infinity : t; };

export function fitMeta(snapshot, { warn = () => {}, maxBytes } = {}) {
  const fits = () => metaFits(snapshot, maxBytes);
  const withText = (snapshot.followups_due ?? [])
    .filter((f) => typeof f.text === 'string')
    .sort((a, b) => Buffer.byteLength(JSON.stringify(b.text)) - Buffer.byteLength(JSON.stringify(a.text)) || a.num - b.num);
  for (const f of withText) {
    if (fits()) return snapshot;
    delete f.text;
    warn(`follow-up ${f.num}: text left out of the snapshot (snapshot/meta too large)`);
  }
  const corr = Array.isArray(snapshot.corrections) ? snapshot.corrections : [];
  while (!fits() && corr.length > 1) {
    let oldest = 0;
    for (let i = 1; i < corr.length; i++) if (timeOf(corr[i]) <= timeOf(corr[oldest])) oldest = i;
    const [gone] = corr.splice(oldest, 1);
    warn(`correction ${gone && gone.id}: left out of the snapshot (snapshot/meta too large)`);
  }
  if (!fits()) {
    for (const c of corr) {
      const short = { resume: cut(c.resume), cause: cut(c.cause) };
      if (short.resume === c.resume && short.cause === c.cause) continue;
      Object.assign(c, short);
      warn(`correction ${c.id}: resume and cause shortened (snapshot/meta too large)`);
    }
  }
  return snapshot;
}
