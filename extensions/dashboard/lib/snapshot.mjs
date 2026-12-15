// Pure snapshot builder. No file I/O except loading match.js; time only from input.now.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeTrackerStats, trackerStatusByNum } from '../../../stats.mjs';
import {
  analyzeFromContent, computeUrgency, parseDate, daysBetween, statusLogAppliedDates,
} from '../../../followup-cadence.mjs';
import { resolveColumns, parseTrackerRow, extractTrackerReportNumbers } from '../../../tracker-parse.mjs';
import { closeDatesByUrl, closeDateForUrl } from '../../../lib/posting-close.mjs';
import { loadYaml } from '../../../lib/yaml-document.mjs';
import { isAggregatorUrl } from '../../../url-key.mjs';
import { summarizeReport } from './report-summary.mjs';
import { validateDossier, validateContact, isLinkedInProfileUrl } from '../../agents/lib/dossiers.mjs';
import { postedIndex, locationIndex, locationOf, pipelinePosted, postingAge, atsOf } from '../../agents/lib/posting-age.mjs';
import { validateSheet } from '../../agents/check-strategy.mjs';
import { effectiveVerdict } from '../../agents/lib/cap-offres.mjs';
import { computeBilan } from './bilan.mjs';
import { mergeDoublons, archive, triageDiscards } from './cap-view.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TZ = 'Europe/Paris';
const TIMELINE_DAYS = 180;
const CANONICAL = new Set(['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP']);
const APPLIED_OR_BEYOND = new Set(['Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired']);

export function loadMatch() {
  const code = readFileSync(join(HERE, '..', 'page', 'js', 'match.js'), 'utf8');
  vm.runInThisContext(code, { filename: 'match.js' });
  return globalThis.CapMatch;
}

let matchCache = null;
const match = () => (matchCache ??= loadMatch());

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const parisDay = (d) => dayFmt.format(d);

function addDaysIso(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const isoDay = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '').trim()) ? String(s).trim() : null);
const httpsOrNull = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);
const ASSET_ID = /^[A-Za-z0-9_-]{8,128}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The CV assets recorded in data/dashboard.json (`cv_assets["<tracker num>"] = {asset_id, file, sha256}`), from its
 * raw text. Malformed JSON or another shape gives {}; only object entries under an integer key are kept.
 * export.mjs uses it too, to find the files to hash.
 */
export function parseCvAssets(text) {
  let doc = null;
  try { doc = JSON.parse(String(text ?? '')); } catch { return {}; }
  const out = {};
  if (!isObj(doc) || !isObj(doc.cv_assets)) return out;
  for (const [k, v] of Object.entries(doc.cv_assets)) if (/^\d+$/.test(k) && isObj(v)) out[String(parseInt(k, 10))] = v;
  return out;
}

const CV_PAGES_MAX = 6;
// Display bounds of apps[i].dossier (ruling R9), so one app item stays well under a snapshot part's size.
const SHEET_STRING_MAX = 300;
const SHEET_LIST_MAX = 8;
const ANSWERS_MAX = 12;
const WHY_DRAFT_MAX = 500;
const ANSWER_Q_MAX = 300;
const ANSWER_A_MAX = 1000;
const REASONS_MAX = 5;
const REASON_MAX = 200;
// Hard export bounds of the dossier texts (a final « … » when cut).
const A_SHORT_MAX = 600;
const LETTER_TEXT_MAX = 6000;
const CONTACT_NOTE_MAX = 600;
const CONTACT_MESSAGE_MAX = 1500;
const SOURCE_CHOICE_MAX = 120;
const CONTACT_NAME_MAX = 120;
const KIT_VALUE_MAX = 300;
const LOCATION_MAX = 120;
const URL_MAX = 500; // an over-long URL is dropped, not cut: a cut URL is a wrong link
const VIA_MAX = 200;
const urlOrNull = (u) => (typeof u === 'string' && [...u].length <= URL_MAX ? u : null);
// A dossier of these statuses keeps no contact in the snapshot (the person is no longer worth writing to).
const CLOSED = new Set(['Rejected', 'Discarded', 'SKIP']);
const clip = (s, max) => {
  const cps = [...s];
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : s;
};
// The validated sheet for display: every string at most 300 characters, every list at most 8 items, at any depth.
const displaySheet = (v) => {
  if (typeof v === 'string') return clip(v, SHEET_STRING_MAX);
  if (Array.isArray(v)) return v.slice(0, SHEET_LIST_MAX).map(displaySheet);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, displaySheet(x)]));
  return v;
};
// The cv_assets entry fields of the CV and of the letter (extensions/agents/record-assets.mjs writes both).
const CV_FIELDS = { asset_id: 'asset_id', file: 'file', sha256: 'sha256', pages: 'pages' };
const LETTER_FIELDS = { asset_id: 'letter_asset_id', file: 'letter_file', sha256: 'letter_sha256', pages: 'letter_pages' };

// url only for an asset id the platform could have issued; pages: the PNG renders of that PDF (entry pages, in
// order, same id rule, at most 6), the only form the page can show (the frame refuses PDF links and downloads).
// stale only when export hashed the recorded file (input.cvFileHashes: {file: sha256 hex}): true means the PDF was
// regenerated after its upload, so its pages are out of date too.
function assetFor(entry, f, hashes) {
  const id = entry && entry[f.asset_id];
  const url = typeof id === 'string' && ASSET_ID.test(id) ? `/_blob/${id}` : null;
  const pages = entry && Array.isArray(entry[f.pages])
    ? entry[f.pages].filter((p) => typeof p === 'string' && ASSET_ID.test(p)).slice(0, CV_PAGES_MAX).map((p) => `/_blob/${p}`)
    : [];
  if (!url && !pages.length) return { url: null, pages: [], stale: null };
  const file = entry[f.file];
  const cur = typeof file === 'string' && Object.hasOwn(hashes, file) ? hashes[file] : null;
  const rec = typeof entry[f.sha256] === 'string' ? entry[f.sha256].toLowerCase() : null;
  return { url, pages, stale: typeof cur === 'string' ? cur.toLowerCase() !== rec : null };
}

function cvFor(entry, hashes) {
  const a = assetFor(entry, CV_FIELDS, hashes);
  return { cv_url: a.url, cv_pages: a.pages, cv_stale: a.stale };
}

// The recruiter contact of a dossier, validated (validateContact) and bounded; null when absent, invalid (a look-alike
// LinkedIn host, a control character...) or when the application is closed. An invalid contact never hides the dossier.
function contactFor(c, status) {
  if (c === undefined || c === null || CLOSED.has(status) || validateContact(c) !== null) return null;
  const text = (v, max) => (typeof v === 'string' ? clip(v, max) : null);
  return {
    name: text(c.name, CONTACT_NAME_MAX),
    title: text(c.title, CONTACT_NAME_MAX),
    profile_url: urlOrNull(c.profile_url),
    search_url: urlOrNull(c.search_url),
    source_url: urlOrNull(c.source_url),
    found_at: c.found_at,
    note: clip(c.note, CONTACT_NOTE_MAX),
    message: clip(c.message, CONTACT_MESSAGE_MAX),
    contacted_at: c.contacted_at,
  };
}

// apps[i].dossier: what the dashboard shows of the dossier prepared for tracker row `num` (data/dossiers.json), with
// its strategy sheet (input.strategies[num], bounded by validateSheet, then for display) and its letter assets. null
// when the store has no valid dossier for that num. Answers and check reasons are bounded for display too.
function dossierFor(store, num, sheets, assetEntry, hashes, status) {
  const d = isObj(store) && isObj(store.dossiers) ? store.dossiers[String(num)] : null;
  if (validateDossier(d) !== null) return null;
  const sheet = isObj(sheets) && Object.hasOwn(sheets, String(num)) && isObj(sheets[String(num)]) ? displaySheet(validateSheet(sheets[String(num)]).sheet) : null;
  const letter = assetFor(assetEntry, LETTER_FIELDS, hashes);
  return {
    state: d.state,
    prepared_at: d.prepared_at,
    letter_state: d.letter.state,
    has_why: typeof d.letter.why === 'string' && d.letter.why.trim() !== '',
    // « Pourquoi cette entreprise ? » drafted by Claude (letter.why_by), shown so the candidate can read and replace it
    why_draft: d.letter.why_by === 'claude' && typeof d.letter.why === 'string' && d.letter.why.trim() !== '' ? clip(d.letter.why, WHY_DRAFT_MAX) : null,
    message: d.message,
    answers: d.answers.slice(0, ANSWERS_MAX).map((x) => ({
      q: clip(x.q, ANSWER_Q_MAX),
      a: clip(x.a, ANSWER_A_MAX),
      a_short: typeof x.a_short === 'string' && x.a_short.trim() ? clip(x.a_short, A_SHORT_MAX) : null,
      origin: x.origin === 'annonce' ? 'annonce' : null,
    })),
    letter_text: typeof d.letter.text === 'string' && d.letter.text.trim() ? clip(d.letter.text, LETTER_TEXT_MAX) : null,
    source_choice: typeof d.source_choice === 'string' && d.source_choice.trim() ? clip(d.source_choice, SOURCE_CHOICE_MAX) : null,
    contact: contactFor(d.contact, status),
    strategy: sheet,
    check_ok: d.check.ok,
    check_reasons: d.check.reasons.slice(0, REASONS_MAX).map((r) => clip(r, REASON_MAX)),
    retouche_pending: d.retouches.some((r) => r.done_at === null),
    validated_at: typeof d.validated_at === 'string' ? d.validated_at : null, // ISO (validateDossier), set by « Valider pour envoi »
    letter_url: letter.url,
    letter_pages: letter.pages,
    letter_stale: letter.stale,
  };
}

// The tracker's Via cell: null when empty or a dash.
const viaOf = (v) => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t && !/^[—–-]+$/.test(t) ? clip(t, VIA_MAX) : null;
};
// One line, at most 120 characters (a final « … » when cut); null when empty.
const locationText = (v) => {
  const t = typeof v === 'string' ? oneLine(v) : '';
  return t ? clip(t, LOCATION_MAX) : null;
};
// « offre fermée » in a note, whatever the case or the accents.
const OFFRE_FERMEE = /offre\s+fermee/;
const offreFermee = (status, notes) => status === 'Discarded'
  && OFFRE_FERMEE.test(String(notes ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
const prepRequestedAt = (items, num) => {
  const r = Object.hasOwn(items, String(num)) ? items[String(num)] : null;
  return isObj(r) && typeof r.requested_at === 'string' ? r.requested_at : null;
};

function parseTracker(content) {
  const lines = String(content ?? '').replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines);
  return lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean);
}

function lastChangeByNum(statusLogContent) {
  const out = new Map();
  for (const line of String(statusLogContent ?? '').replace(/\r/g, '').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const c = line.split('\t');
    const num = parseInt(c[0], 10);
    const d = isoDay(c[1]);
    if (!Number.isInteger(num) || !d) continue;
    if (!out.has(num) || d > out.get(num)) out.set(num, d);
  }
  return out;
}

function parsePipeline(content) {
  const offers = [];
  for (const line of String(content ?? '').replace(/\r/g, '').split('\n')) {
    const m = /^\s*-\s*\[ \]\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const parts = m[1].split('|').map((s) => s.trim());
    if (!parts[0]) continue;
    offers.push({ url: parts[0], company: parts[1] || null, role: parts[2] || null });
  }
  return offers;
}

function profileDoc(profileYaml) {
  let doc = null;
  try { doc = loadYaml(String(profileYaml ?? '')); } catch { doc = null; }
  return isObj(doc) ? doc : null;
}

const oneLine = (v) => String(v).replace(/[\s\p{Cc}]+/gu, ' ').trim();
// A kit value: a one-line string (a number is written as is), at most 300 characters; anything else is absent.
function kitText(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = oneLine(v);
  return t ? clip(t, KIT_VALUE_MAX) : null;
}

// '06 12 34 56 78' (a French number of 10 digits starting with 0) -> '+33 6 12 34 56 78'; any other number: null.
function phoneIntl(phone) {
  const d = String(phone).replace(/[\s.\-()]/g, '');
  const m = /^0([1-9])(\d{8})$/.exec(d);
  return m ? `+33 ${m[1]} ${m[2].replace(/(\d{2})(?=\d)/g, '$1 ')}` : null;
}

// 'linkedin.com/in/x' or any linkedin host variant -> 'https://www.linkedin.com/in/x'; not a LinkedIn profile: null.
function linkedinUrl(v) {
  const t = kitText(v);
  if (!t) return null;
  const u = t.replace(/^(?:https?:\/\/)?(?:www\.|fr\.)?linkedin\.com\//i, 'https://www.linkedin.com/');
  return isLinkedInProfileUrl(u) ? u : null;
}

// data/form-kit.json ({schema:1, values:{notice?, salary_sentence?, mobility?, agent_public?}}): the answers entered in the page.
// Absent or unreadable: {}.
const FORM_KIT_KEYS = ['notice', 'salary_sentence', 'mobility', 'agent_public'];
function formKitValues(text) {
  let doc = null;
  try { doc = JSON.parse(String(text ?? '')); } catch { return {}; }
  const v = isObj(doc) && isObj(doc.values) ? doc.values : {};
  const out = {};
  for (const key of FORM_KIT_KEYS) if (typeof v[key] === 'string') out[key] = v[key];
  return out;
}

// snapshot.kit: [{key, label, value}], the facts the candidate retypes in application forms, read from the
// profile (candidate, cover_letter.notice_period_days, form_kit) and, over it, data/form-kit.json. An absent field
// is left out; an unreadable profile gives [].
export function buildKit(profileYaml, formKitJson) {
  const doc = profileDoc(profileYaml);
  if (!doc) return [];
  const c = isObj(doc.candidate) ? doc.candidate : {};
  const k = { ...(isObj(doc.form_kit) ? doc.form_kit : {}), ...formKitValues(formKitJson) };
  const out = [];
  const add = (key, label, value) => { if (value) out.push({ key, label, value }); };
  const full = kitText(c.full_name);
  const sp = full ? full.indexOf(' ') : -1;
  add('first_name', 'Prénom', full ? (sp < 0 ? full : full.slice(0, sp)) : null);
  add('last_name', 'Nom', sp < 0 ? null : full.slice(sp + 1));
  add('civilite', 'Civilité', kitText(isObj(doc.form_kit) ? doc.form_kit.civilite : null));
  add('email', 'E-mail', kitText(c.email));
  const phone = kitText(c.phone);
  add('phone', 'Téléphone', phone);
  add('phone_intl', 'Téléphone (international)', phone ? phoneIntl(phone) : null);
  add('city', 'Ville', kitText(c.location));
  add('linkedin', 'LinkedIn', linkedinUrl(c.linkedin));
  add('driving_licence', 'Permis', kitText(k.driving_licence));
  if (Array.isArray(k.languages)) {
    for (const l of k.languages) {
      if (isObj(l)) add('language', kitText(l.name), kitText(l.level));
    }
  }
  add('years_experience', 'Expérience (années)', kitText(c.years_of_experience));
  const days = isObj(doc.cover_letter) ? doc.cover_letter.notice_period_days : null;
  add('notice', 'Préavis', kitText(k.notice) ?? (Number.isFinite(days) && days >= 0 ? `${days} jours` : null));
  const consents = isObj(k.consents) ? k.consents : {};
  add('consent_data', 'Consentement données', kitText(consents.data_processing));
  add('consent_offers', 'Consentement offres', kitText(consents.job_offers_email));
  add('salary_digits', 'Salaire (chiffres)', kitText(k.salary_digits));
  add('salary_sentence', 'Phrase salaire', kitText(k.salary_sentence));
  add('mobility', 'Mobilité', kitText(k.mobility));
  add('agent_public', 'Agent public', kitText(k.agent_public));
  return out;
}

// apps[i].tri: the verdict that counts for an Evaluated row of data/cap-offres.json, or null. raison is the tri's own
// reason, null once the candidate chose (par_candidat true); at is the date of the decision that counts.
function triFor(item, status) {
  if (status !== 'Evaluated' || !isObj(item) || !isObj(item.tri)) return null;
  const verdict = effectiveVerdict(item);
  if (!verdict) return null;
  const par = isObj(item.tri.par_candidat) ? item.tri.par_candidat : null;
  const str = (v) => (typeof v === 'string' ? v : null);
  return { verdict, raison: par ? null : str(item.tri.raison), par_candidat: !!par, at: par ? str(par.at) : str(item.tri.at) };
}

const ROUTINE_HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ROUTINE_HEURE_DEFAULT = '07:00';
const ECHECS_MAX = 10;
const ECHEC_TEXT_MAX = 120;
// snapshot.routine: the last routine run (data/routine-state.json, readRunStatus) and the hour it is expected at
// (cap.routine_heure of the profile, HH:MM, else 07:00). Failures are bounded so snapshot/meta stays small.
function routineFor(runStatus, profileYaml) {
  const doc = profileDoc(profileYaml);
  const h = doc && isObj(doc.cap) ? doc.cap.routine_heure : null;
  const heure = typeof h === 'string' && ROUTINE_HEURE.test(h) ? h : ROUTINE_HEURE_DEFAULT;
  if (!isObj(runStatus) || typeof runStatus.at !== 'string') return { at: null, echecs: [], heure };
  const echecs = (Array.isArray(runStatus.echecs) ? runStatus.echecs : [])
    .filter((e) => isObj(e) && typeof e.etape === 'string' && typeof e.cause === 'string')
    .slice(0, ECHECS_MAX)
    .map((e) => ({ etape: clip(oneLine(e.etape), ECHEC_TEXT_MAX), cause: clip(oneLine(e.cause), ECHEC_TEXT_MAX) }));
  return { at: runStatus.at, echecs, heure };
}

function firstName(profileYaml) {
  let doc = null;
  try { doc = loadYaml(String(profileYaml ?? '')); } catch { doc = null; }
  const name = doc && doc.candidate && doc.candidate.full_name;
  if (typeof name !== 'string') return null;
  return name.trim().split(/\s+/)[0] || null;
}

// Urgency is re-derived from input.now with followup-cadence's own exported
// math: analyzeFromContent reads the wall clock for it.
function followupsDue(trackerContent, followupsContent, statusLogContent, today) {
  const res = analyzeFromContent(trackerContent, followupsContent, { statusLogContent });
  if (res.error) return { due: [], byNum: new Map() };
  const now = parseDate(today);
  const byNum = new Map();
  const due = [];
  for (const e of res.entries) {
    let urgency = e.urgency;
    if (urgency !== 'cold') {
      if (e.nextOverride) {
        urgency = daysBetween(parseDate(e.nextOverride), now) >= 0 ? 'overdue' : 'waiting';
      } else {
        const appDate = parseDate(e.appliedDate);
        if (!appDate) continue;
        const last = e.followups[0] ? e.followups[0].date : null;
        const lastD = last ? parseDate(last) : null;
        urgency = computeUrgency(e.status, daysBetween(appDate, now), lastD ? daysBetween(lastD, now) : null, e.followupCount);
      }
    }
    byNum.set(e.num, { next: e.nextFollowupDate, urgency });
    if (urgency === 'overdue' || urgency === 'urgent') {
      due.push({ num: e.num, company: e.company, role: e.role, due: e.nextFollowupDate, urgency });
    }
  }
  due.sort((a, b) => (a.urgency === b.urgency ? 0 : a.urgency === 'urgent' ? -1 : 1) || a.num - b.num);
  return { due, byNum };
}

const ANALYSES_DAYS = 30;
// snapshot.analyses: the « Analyser cette offre » requests of the last 30 days (data/cap-analyses.json), oldest first.
// The pasted text stays in the registry.
function analysesFor(items, now) {
  if (!isObj(items)) return [];
  const since = now.getTime() - ANALYSES_DAYS * 86400000;
  return Object.entries(items)
    .filter(([, it]) => isObj(it) && Date.parse(it.requested_at) >= since)
    .map(([id, it]) => ({ id, url: it.url, state: it.state, num: it.num ?? null, raison: it.raison ?? null, requested_at: it.requested_at }))
    .sort((a, b) => (a.requested_at === b.requested_at ? (a.id < b.id ? -1 : 1) : a.requested_at < b.requested_at ? -1 : 1));
}

const CORRECTIONS_DAYS = 7;
const CORRECTIONS_MAX = 20;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// The `repo` (owner/name) of data/dashboard.json, or null when absent or not that shape (and never "." / ".." parts).
function repoOf(text) {
  let doc = null;
  try { doc = JSON.parse(String(text ?? '')); } catch { return null; }
  const repo = isObj(doc) ? doc.repo : null;
  return typeof repo === 'string' && REPO.test(repo) && repo.split('/').every((p) => p !== '.' && p !== '..') ? repo : null;
}
// snapshot.corrections: the repairs of the last 7 Paris days (data/corrections.json), newest first, 20 at most; pr_url
// is the pull request link when the entry has a pr and dashboard.json names the repo.
function correctionsFor(items, dashboardJson, now) {
  if (!Array.isArray(items)) return [];
  const since = addDaysIso(parisDay(now), -(CORRECTIONS_DAYS - 1));
  const repo = repoOf(dashboardJson);
  return items
    .filter((it) => isObj(it) && Number.isFinite(Date.parse(it.at)) && parisDay(new Date(it.at)) >= since)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, CORRECTIONS_MAX)
    .map((it) => ({ ...it, pr_url: repo && Number.isInteger(it.pr) && it.pr > 0 ? `https://github.com/${repo}/pull/${it.pr}` : null }));
}

export function buildSnapshot(input) {
  const now = input.now;
  const today = parisDay(now);
  const rows = parseTracker(input.trackerContent);
  const statusByNum = trackerStatusByNum(input.trackerContent);
  const loggedApplied = statusLogAppliedDates(input.statusLogContent);
  const lastChange = lastChangeByNum(input.statusLogContent);
  const postedIdx = postedIndex(input.scanHistoryContent ?? '');
  const locIdx = locationIndex(input.scanHistoryContent ?? '');
  const pipePosted = pipelinePosted(input.pipelineContent ?? '');
  const prepRequests = isObj(input.prepRequests) ? input.prepRequests : {};
  const closeIndex = closeDatesByUrl(input.scanHistoryContent ?? '');
  const reports = (input.reports ?? []).map((r) => summarizeReport(r.content, r.num));
  const reportByNum = new Map(reports.map((r) => [r.num, r]));
  const { due, byNum: fu } = followupsDue(input.trackerContent, input.followupsContent, input.statusLogContent, today);
  const { normalizeCompany, domainsFromUrl } = match();
  const cvAssets = parseCvAssets(input.dashboardJson);
  const cvHashes = isObj(input.cvFileHashes) ? input.cvFileHashes : {};
  const capItems = isObj(input.capOffres) ? input.capOffres : {};
  const capItem = (num) => (Object.hasOwn(capItems, String(num)) && isObj(capItems[String(num)]) ? capItems[String(num)] : null);
  const capTri = (num) => { const it = capItem(num); return it && isObj(it.tri) ? it.tri : null; };

  const apps = rows.filter((row) => CANONICAL.has(statusByNum.get(row.num))).map((row) => {
    const status = statusByNum.get(row.num);
    const reportNum = extractTrackerReportNumbers(row.report, row.notes)[0] ?? null;
    const rep = reportNum != null ? reportByNum.get(reportNum) : null;
    // The first linked report's URL first, as in select-for-prep.mjs: a re-evaluated republication keeps its row
    // keyed on the old URL (merge-tracker matches on it) while the new report names the posting that is live.
    const url = (rep ? rep.url : null) || httpsOrNull(row.url);
    const score = parseFloat(String(row.score || '').replace(/\*/g, ''));
    const date = isoDay(row.date);
    const appliedOn = loggedApplied.get(row.num) || (APPLIED_OR_BEYOND.has(status) ? date : null);
    const f = fu.get(row.num);
    return {
      num: row.num,
      date: row.date,
      company: row.company,
      role: row.role,
      score: Number.isNaN(score) ? null : score,
      status,
      url,
      report_num: reportNum,
      applied_on: appliedOn || null,
      last_change: lastChange.get(row.num) ?? null,
      next_followup: f ? f.next : null,
      followup_urgency: f ? f.urgency : null,
      closes_at: (url && closeDateForUrl(closeIndex, url)) || null,
      posted: postingAge({ urls: [url], reportNum, evaluatedOn: date, index: postedIdx, pipeline: pipePosted, today }),
      ats: atsOf(url),
      location: locationText(row.location) ?? locationText(locationOf([url], locIdx)),
      via: viaOf(row.via),
      salary: rep ? rep.salary : null,
      prep_requested_at: prepRequestedAt(prepRequests, row.num),
      // An offer seen only on an aggregator, not at the employer (the select-for-prep test): the sheet shows a note.
      unconfirmed: status === 'Evaluated' && typeof url === 'string' && isAggregatorUrl(url),
      ...cvFor(cvAssets[String(row.num)], cvHashes),
      dossier: dossierFor(input.dossiers, row.num, input.strategies, cvAssets[String(row.num)], cvHashes, status),
      tri: triFor(capItem(row.num), status),
      first_seen_at: typeof capItem(row.num)?.first_seen_at === 'string' ? capItem(row.num).first_seen_at : null,
      commune: typeof capTri(row.num)?.commune === 'string' ? capTri(row.num).commune : null,
      offre_fermee: offreFermee(status, row.notes),
      notes: row.notes, // read by mergeDoublons only, never exported
    };
  });
  // What the dashboard shows: duplicates folded into one card, then old closed or set-aside rows archived. The
  // timeline, the companies and the proposals still see every row.
  const shown = archive(mergeDoublons(apps, capItems), now).map(({ notes, ...a }) => a);
  const shownByNum = new Map(shown.map((a) => [a.num, a]));
  // An absorbed row answers to the card that kept it (an archived kept card takes its rows with it).
  const keptNum = new Map();
  for (const a of shown) for (const src of a.sources ?? []) keptNum.set(src.num, a.num);
  // Postings set aside at triage, unless already in the tracker: an archived or absorbed row still counts, and so does
  // a row whose status is not canonical (its own URL cell).
  const ecarteesTriage = triageDiscards(input.discardLogContent, input.scanHistoryContent, input.pipelineContent,
    [...apps, ...rows.map((r) => ({ url: r.url }))], now);

  // Status proposals (data/proposals.json, validated by export): only for an application the dashboard shows, whose
  // status they would change. A proposal for an absorbed row goes to the card kept; one for an archived row is dropped.
  const proposals = (Array.isArray(input.proposals) ? input.proposals : [])
    .filter(isObj)
    .map((p) => ({ p, app: shownByNum.get(keptNum.get(p.ref) ?? p.ref) }))
    .filter(({ p, app }) => app && app.status !== p.to_status)
    .map(({ p, app }) => ({ id: p.id, ref: app.num, company: app.company, from_status: app.status, to_status: p.to_status, evidence: p.evidence }));
  // The follow-up text to copy (data/relances.json, validated by export), when there is one.
  const relances = isObj(input.relances) ? input.relances : {};
  // Only for a row the dashboard shows as its own card (not absorbed, not archived).
  const followups = due.filter((f) => shownByNum.has(f.num)).map((f) => {
    const r = Object.hasOwn(relances, String(f.num)) ? relances[String(f.num)] : null;
    return isObj(r) && typeof r.text === 'string' ? { ...f, text: r.text } : f;
  });

  const days = [];
  for (let i = TIMELINE_DAYS - 1; i >= 0; i--) days.push({ date: addDaysIso(today, -i), evaluated: 0, applied: 0 });
  const dayIdx = new Map(days.map((d, i) => [d.date, i]));
  for (const a of apps) {
    const e = dayIdx.get(isoDay(a.date));
    if (e != null) days[e].evaluated++;
    const p = dayIdx.get(a.applied_on);
    if (p != null) days[p].applied++;
  }

  // Domains feed the Outlook sender watches: one must name one employer. A job board or aggregator (career-ops'
  // own list, then match.js's) would pull in a whole board's mail; a domain two companies share names neither.
  const companies = [];
  const byNorm = new Map();
  for (const a of apps) {
    const norm = normalizeCompany(a.company);
    let c = byNorm.get(norm);
    if (!c) { c = { name: a.company, norm, domains: [] }; byNorm.set(norm, c); companies.push(c); }
    if (a.url && !isAggregatorUrl(a.url)) for (const d of domainsFromUrl(a.url)) if (!c.domains.includes(d)) c.domains.push(d);
  }
  const owners = new Map();
  for (const c of companies) for (const d of c.domains) owners.set(d, (owners.get(d) || 0) + 1);
  for (const c of companies) c.domains = c.domains.filter((d) => owners.get(d) === 1);

  return {
    schema: 1,
    generation: now.toISOString(),
    generated_at: now.toISOString(),
    profile: { first_name: firstName(input.profileYaml) },
    kit: buildKit(input.profileYaml, input.formKitJson),
    apps: shown,
    offers: parsePipeline(input.pipelineContent),
    stats: computeTrackerStats(input.trackerContent),
    timeline: days,
    followups_due: followups,
    reports,
    proposals,
    companies,
    ecartees_triage: ecarteesTriage,
    analyses: analysesFor(input.capAnalyses, now),
    corrections: correctionsFor(input.corrections, input.dashboardJson, now),
    routine: routineFor(input.routineState, input.profileYaml),
    bilan: computeBilan({
      scanHistoryContent: input.scanHistoryContent,
      trackerContent: input.trackerContent,
      routineAt: isObj(input.routineState) && typeof input.routineState.at === 'string' ? input.routineState.at : null,
      now,
    }),
  };
}
