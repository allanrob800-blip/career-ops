// Deterministic tri of the Evaluated offers (Cap): rules read from config/profile.yml `cap_tri`, one verdict per
// offer from its famille, commune and terrain_region. Pure functions; the CLI is ../tri.mjs.
import { loadYaml } from '../../../lib/yaml-document.mjs';
import { haversineKm } from './geo.mjs';
import { cleanText } from './cap-offres.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The cap_tri rules of a profile.yml text, or null when the block is absent or its reference/radius is invalid. */
export function readTriRules(profileYaml) {
  let doc;
  try { doc = loadYaml(String(profileYaml ?? '')); } catch { return null; }
  const b = isObj(doc) ? doc.cap_tri : null;
  if (!isObj(b)) return null;
  const ref = isObj(b.reference) ? b.reference : null;
  if (!ref || !isNum(ref.lat) || !isNum(ref.lon)) return null;
  if (!isNum(b.rayon_km) || b.rayon_km <= 0) return null;
  const familles = (Array.isArray(b.familles) ? b.familles : [])
    .filter((f) => isObj(f) && str(f.nom))
    .map((f) => ({ nom: str(f.nom), intitules: (Array.isArray(f.intitules) ? f.intitules : []).map(str).filter(Boolean) }));
  const t = isObj(b.terrain) ? b.terrain : {};
  return {
    familles,
    reference: { ville: str(ref.ville), lat: ref.lat, lon: ref.lon },
    rayon_km: b.rayon_km,
    terrain: { region: cleanText(t.region, 60), accepte: t.accepte === true },
  };
}

/** True when famille is a family of the rules (so the tri reaches the location rows). */
export const isKnownFamille = (famille, rules) => typeof famille === 'string' && famille !== 'autre' && rules.familles.some((f) => f.nom === famille);

/** { verdict, raison } of a tri ({famille, metier, commune, terrain_region}) given the commune's coords (or null). */
export function decide(tri, coords, rules) {
  const metier = str(tri.metier) ?? 'non précisé';
  const commune = str(tri.commune);
  const known = tri.famille === 'autre' || (typeof tri.famille === 'string' && rules.familles.some((f) => f.nom === tri.famille));
  if (tri.famille === 'autre') return { verdict: 'ecarte', raison: `Autre métier : ${metier}` };
  if (!known) return { verdict: 'a_verifier', raison: `Métier à confirmer : ${metier}` };
  const terrainOk = tri.terrain_region === 'oui' && rules.terrain.accepte;
  if (commune === null && terrainOk) return { verdict: 'garde', raison: null };
  if (commune === null) return { verdict: 'a_verifier', raison: 'Lieu inconnu : où se trouve le poste ?' };
  if (!coords) return { verdict: 'a_verifier', raison: `Lieu à situer : ${commune}` };
  const km = haversineKm(rules.reference, coords);
  if (km <= rules.rayon_km) return { verdict: 'garde', raison: null };
  if (terrainOk) return { verdict: 'garde', raison: null };
  if (tri.terrain_region === 'inconnu') return { verdict: 'a_verifier', raison: `Poste de terrain : le secteur couvre-t-il ${rules.terrain.region ?? 'ta région'} ?` };
  return { verdict: 'ecarte', raison: `Hors zone : ${commune}, ${Math.round(km)} km` };
}

const parisParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
function parisOffsetMs(utcMs) {
  const p = Object.fromEntries(parisParts.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** UTC ISO of 12:00 Europe/Paris on a YYYY-MM-DD day (DST-aware), or null for another shape. */
export function parisNoonIso(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof day === 'string' ? day : '');
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], 12);
  if (Number.isNaN(wall)) return null;
  return new Date(wall - parisOffsetMs(wall - parisOffsetMs(wall))).toISOString();
}
