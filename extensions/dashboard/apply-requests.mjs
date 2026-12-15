#!/usr/bin/env node
// Applies change requests written by the dashboard page: status and note strictly through set-status.mjs;
// why, retouche, valider, devalider and contacte only in the dossier store {DATA_ROOT}/data/dossiers.json, preparer only
// in data/prep-requests.json and relance only in data/follow-ups.md, never in the tracker.
// Usage: node apply-requests.mjs --in <file> [--dry-run]
//   <file> is the output of `db_query requests` (or `db_list requests`): one JSON object per line,
//   {id, data, version, updatedAt}; lines that are not such an object (the summary, a wrapper) are ignored.
//   A JSON array of {id, data, version?} is accepted too.
// Prints {"ops":[…], "batches":[[…],…], "results":[…]} on stdout:
//   results  [{id, state: "applied"|"rejected"|"would_apply", reason, applied_at, from_status_seen?}]
//   ops      every write-back, as db_write ops: merge of the result fields only, with ifVersion
//   batches  the same ops cut into db_write calls of at most 50 ops (one call per batch, in order)
// Only entries whose data.state is exactly "pending" are considered. They run in created_at order, then id.
// The dossier requests of one run (why, retouche, valider, devalider, contacte) change one in-memory store, written once
// at the end (not in --dry-run). preparer writes data/prep-requests.json and relance data/follow-ups.md, likewise once.
// A preparer request with force_unconfirmed: true (the page sends it for an offer seen only on an aggregator; a strict
// boolean, any other value is ignored)
// lifts the « unconfirmed at employer » refusal only, and the flag is stored with the request, tied to the posting key
// of the row's URL (force_url_key, url-key.mjs postingKey).
// remettre / ecarter write data/cap-offres.json (par_candidat) and remettre_url adds a line to data/pipeline.md, likewise once.
// analyser writes data/cap-analyses.json (the page's « Analyser cette offre », worked off by the Cap session) and kit
// data/form-kit.json (answers shown in the form kit), likewise once.
// depanner and annuler_correction are queued in data/depannage-a-faire.json (one item per request id, 20 at most), likewise
// once: the Cap session handles the queue on its next wake, whoever applied the requests (the session or the routine).
// annuler_correction reads data/corrections.json to refuse a correction that cannot be undone (not code, not en_service,
// or no sha to revert).
// Every non-dry-run pass also removes the recruiter contact of the dossiers whose row is Rejected, Discarded or SKIP.
import { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot, resolveTrackerPath } from '../../path-resolver.mjs';
import { trackerStatusByNum } from '../../stats.mjs';
import { parseTrackerRow, resolveColumns } from '../../tracker-parse.mjs';
import { parseFollowups } from '../../followup-cadence.mjs';
import { sectionKind } from '../../lib/pipeline-sections.mjs';
import { parseDbLines } from './lib/db-lines.mjs';
import { readDossiers, writeDossiers, setWhy, addRetouche, setValidated, clearValidated, setContacted, purgeContact, normalizeText } from '../agents/lib/dossiers.mjs';
import { readCapOffresForWrite, writeCapOffres, itemOf, isoOrNull } from '../agents/lib/cap-offres.mjs';
import { keyOf, scanIndex, pendingKeys } from './lib/cap-view.mjs';
import { readPrepRequests, writePrepRequests } from '../agents/lib/prep-requests.mjs';
import { readCapAnalyses, writeCapAnalyses } from '../agents/lib/cap-analyses.mjs';
import { readCorrections } from '../agents/lib/corrections.mjs';
import { readQueue, writeQueue, enqueue, REQUEST_ID } from '../agents/lib/depannage-queue.mjs';
import { exclusion, loadInput } from '../agents/select-for-prep.mjs';
import { postingKey } from '../../url-key.mjs';

const execFileP = promisify(execFile);
const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SET_STATUS = join(PROJECT_ROOT, 'set-status.mjs');
const TZ = 'Europe/Paris';
const MAX_OPS = 50; // db_write: 1 to 50 ops per call

export const CANONICAL_STATUSES = ['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP'];
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
// Request types that change a dossier: type → how dossiers.mjs applies the request data to the store.
// why / retouche carry a text; valider (« Valider pour envoi », at = created_at) carries the prepared_at of the dossier
// the page showed (refused when the dossier was prepared again since); devalider carries nothing.
const DOSSIER_UPDATES = {
  why: (store, d) => setWhy(store, d.ref, d.text, d.created_at),
  retouche: (store, d) => addRetouche(store, d.ref, d.text, d.created_at),
  valider: (store, d) => setValidated(store, d.ref, d.created_at, d.prepared_at),
  devalider: (store, d) => clearValidated(store, d.ref),
  contacte: (store, d) => setContacted(store, d.ref, d.created_at),
};
const CLOSED = new Set(['Rejected', 'Discarded', 'SKIP']);
const SENT = new Set(['Applied', 'Responded', 'Assessment', 'Interview']);
const PREPARED = new Set(['pret', 'a_verifier']);
// Requests with no data beyond the ref.
const REF_ONLY = new Set(['preparer', 'relance']);
const TEXT_TYPES = new Set(['why', 'retouche']);
// « Remettre » / « Écarter » (the candidate's verdict on an evaluated offer) and « Remettre dans la liste » (a posting
// set aside at triage, by URL; no ref).
const SORT_VERDICT = { remettre: 'garde', ecarter: 'ecarte' };
const URL_MAX = 500;
// « Analyser cette offre » (a posting URL, optionally the pasted text) and the form-kit answers entered in the page.
const TEXT_MAX = 20000;
const KIT_KEYS = ['notice', 'salary_sentence', 'mobility', 'agent_public'];
const KIT_VALUE_MAX = 300;
const SOUCIS = ['routine_echec', 'routine_absente', 'donnees_anciennes'];
const CORRECTION_ID = /^c-[a-z0-9-]{8,32}$/;
const isDossierType = (type) => typeof type === 'string' && Object.hasOwn(DOSSIER_UPDATES, type);

const short = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'set-status failed';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Europe/Paris calendar day (YYYY-MM-DD) of an ISO timestamp. */
export const parisDay = (iso) => dayFmt.format(new Date(Date.parse(iso)));

// An https posting URL of at most 500 characters, with no control character, space or |, that has a posting key.
function isPostingUrl(url) {
  if (typeof url !== 'string' || url.length > URL_MAX || CONTROL_CHARS.test(url) || /[\s|]/.test(url)) return false;
  let protocol = null;
  try { protocol = new URL(url).protocol; } catch { /* not a URL */ }
  return protocol === 'https:' && !!keyOf(url);
}

/** Returns an error string, or null when the request data is valid. */
export function validate(data) {
  if (!isObj(data)) return 'missing or malformed data';
  if (data.type !== 'status' && data.type !== 'note' && !isDossierType(data.type) && !REF_ONLY.has(data.type) && data.type !== 'remettre_url' && data.type !== 'analyser' && data.type !== 'kit' && data.type !== 'depanner' && data.type !== 'annuler_correction' && !Object.hasOwn(SORT_VERDICT, data.type)) return 'unknown request type';
  if (data.type === 'depanner') {
    if (typeof data.souci !== 'string' || !SOUCIS.includes(data.souci)) return 'souci must be routine_echec, routine_absente or donnees_anciennes';
  } else if (data.type === 'annuler_correction') {
    if (typeof data.id !== 'string' || !CORRECTION_ID.test(data.id)) return 'invalid correction id';
  } else if (data.type === 'analyser') {
    if (!isPostingUrl(data.url)) return 'invalid url';
    if (data.text !== undefined && data.text !== null) {
      if (typeof data.text !== 'string' || data.text.length < 1 || data.text.length > TEXT_MAX) return 'text must be 1 to 20000 characters';
      if (/[\u0000-\u0008\u000B-\u001F\u007F]/.test(data.text)) return 'text contains control characters';
    }
  } else if (data.type === 'kit') {
    if (!KIT_KEYS.includes(data.key)) return 'key must be notice, salary_sentence, mobility or agent_public';
    if (typeof data.value !== 'string' || data.value.trim().length < 1 || data.value.length > KIT_VALUE_MAX || CONTROL_CHARS.test(data.value)) {
      return 'value must be 1 to 300 characters on one line';
    }
  } else if (data.type === 'remettre_url') {
    if (!isPostingUrl(data.url)) return 'url must be an https URL of at most 500 characters, with no control character, space or |';
  } else if (!Number.isInteger(data.ref) || data.ref <= 0) return 'ref must be a positive integer';
  if (typeof data.created_at !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(data.created_at) || Number.isNaN(Date.parse(data.created_at))) {
    return 'created_at is not a valid date';
  }
  if (data.note !== undefined && data.note !== null) {
    if (typeof data.note !== 'string') return 'note must be a string';
    if (data.note.length > 500) return 'note exceeds 500 characters';
    if (CONTROL_CHARS.test(data.note)) return 'note contains control characters';
  }
  if (TEXT_TYPES.has(data.type)) {
    if (typeof data.text !== 'string') return 'text must be a string';
    if (CONTROL_CHARS.test(data.text)) return 'text contains control characters (line breaks included)';
    if (normalizeText(data.text) === null) return 'text must be 1 to 500 characters with no control character';
  } else if (data.type === 'valider') {
    if (typeof data.prepared_at !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(data.prepared_at) || Number.isNaN(Date.parse(data.prepared_at))) {
      return 'prepared_at must be the ISO date of the dossier the page showed';
    }
  } else if (isDossierType(data.type) || REF_ONLY.has(data.type) || data.type === 'remettre_url' || data.type === 'analyser' || data.type === 'kit' || data.type === 'depanner' || data.type === 'annuler_correction') {
    // devalider, contacte, preparer, relance, remettre_url: nothing more to check
  } else if (Object.hasOwn(SORT_VERDICT, data.type)) {
    if (!isoOrNull(data.created_at)) return 'created_at must be an ISO timestamp';
  } else if (data.type === 'status') {
    if (!CANONICAL_STATUSES.includes(data.to_status)) return 'to_status is not a canonical status';
    if (!CANONICAL_STATUSES.includes(data.from_status)) {
      return 'status request without a canonical from_status (written by an older page): ask again from the dashboard';
    }
  } else if (!data.note) {
    return 'note request without a note';
  }
  return null;
}

/** Reads the requests file: a JSON array, or the db_query / db_list line format. */
export const parseInput = parseDbLines;

function currentStatus(ref) {
  const path = resolveTrackerPath(getCareerOpsRoot());
  const content = existsSync(path) ? readFileSync(path, 'utf8') : '';
  return trackerStatusByNum(content).get(ref) ?? null;
}

// set-status --json prints one JSON document last on stdout (pretty-printed on success).
function lastJson(stdout) {
  const s = String(stdout ?? '').trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const i = s.lastIndexOf('\n{');
  try { return i >= 0 ? JSON.parse(s.slice(i + 1)) : null; } catch { return null; }
}

const trackerContent = () => {
  const path = resolveTrackerPath(getCareerOpsRoot());
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
};

// Atomic text write: a temporary file beside the target, then a rename over it.
function writeTextAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// The dossier store of one run, read on its first dossier request and written with writeStore(root, store).
function dossierSession(writeStore = writeDossiers) {
  let root = null;
  let store = null;
  let readError = null;
  let changed = false;
  const load = () => {
    if (store || readError) return;
    try {
      root = getCareerOpsRoot();
      store = readDossiers(root);
    } catch (e) {
      readError = short(`cannot read data/dossiers.json: ${e.message}`);
    }
  };
  return {
    /** Applies one valid dossier request to the in-memory store: null, or the reason it was refused. */
    apply(data) {
      load();
      if (readError) return readError;
      const res = DOSSIER_UPDATES[data.type](store, data);
      if (!res.ok) return res.reason;
      changed = true;
      return null;
    },
    /** The dossier of this ref in the current store, or null (also when the store cannot be read). */
    dossier(ref) {
      load();
      return store && Object.hasOwn(store.dossiers, String(ref)) ? store.dossiers[String(ref)] : null;
    },
    /** Removes the contact of every dossier whose row is closed (Rejected, Discarded, SKIP). */
    purgeClosed(statuses) {
      load();
      if (!store) return;
      for (const num of Object.keys(store.dossiers)) {
        if (CLOSED.has(statuses.get(Number(num))) && purgeContact(store, num)) changed = true;
      }
    },
    /** Writes the store when something changed it: null, or the reason the write failed. */
    save() {
      if (!changed) return null;
      try {
        writeStore(root, store);
        return null;
      } catch (e) {
        return short(`cannot write data/dossiers.json: ${e.message}`);
      }
    },
  };
}

// « Préparer le dossier » requests of one run: data/prep-requests.json, the first request date of a row is kept.
function prepSession(writeReg = writePrepRequests) {
  let root = null;
  let reg = null;
  let changed = false;
  let input = null;
  return {
    /**
     * Why select-for-prep would still leave this row out once requested (everything but the score floor), in French,
     * or null. The routine's own rules are reused, not copied. force (force_unconfirmed) lifts the aggregator
     * check only, as select-for-prep does for a forced entry.
     */
    unpreparable(ref, force = false) {
      if (!input) input = loadInput(getCareerOpsRoot());
      const r = input.rows.find((x) => x.num === ref);
      const why = r ? exclusion(r, input.legitimacyByReport, {}, true, force === true) : null;
      return why ? (PREP_REFUSAL[why] ?? `la routine ne préparera pas cette offre (${why})`) : null;
    },
    /** The posting key of the row's URL, as select-for-prep reads it (report first, then tracker), or null. */
    urlKey(ref) {
      if (!input) input = loadInput(getCareerOpsRoot());
      const r = input.rows.find((x) => x.num === ref);
      return r && typeof r.url === 'string' ? (postingKey(r.url) || null) : null;
    },
    // force_unconfirmed is stored only as the boolean true, with force_url_key, the posting key of the row's current
    // URL (select-for-prep honours the flag only while the URL keeps that key). A forced request over an earlier entry
    // sets both and keeps the first date.
    apply(data) {
      if (!reg) { root = getCareerOpsRoot(); reg = readPrepRequests(root); }
      const key = String(data.ref);
      let force = {};
      if (data.force_unconfirmed === true) {
        const urlKey = this.urlKey(data.ref);
        force = { force_unconfirmed: true, ...(urlKey ? { force_url_key: urlKey } : {}) };
      }
      if (!Object.hasOwn(reg.items, key)) {
        reg.items[key] = { requested_at: data.created_at, ...force };
        changed = true;
      } else if (force.force_unconfirmed && (reg.items[key].force_unconfirmed !== true || reg.items[key].force_url_key !== force.force_url_key)) {
        const { force_url_key: _old, ...rest } = reg.items[key];
        reg.items[key] = { ...rest, ...force };
        changed = true;
      }
    },
    save() {
      if (!changed) return null;
      try {
        writeReg(root, reg);
        return null;
      } catch (e) {
        return short(`cannot write data/prep-requests.json: ${e.message}`);
      }
    },
  };
}

const PREP_REFUSAL = {
  'no score': 'offre sans note : la routine ne la préparera pas',
  'no evaluation report': "offre sans rapport d'évaluation : la routine ne la préparera pas",
  'legitimacy Suspicious': 'annonce jugée suspecte : la routine ne la préparera pas',
  'tri ecarte': "offre écartée : remets-la d'abord",
  'tri a_verifier': "offre à vérifier : garde-la d'abord",
  'unconfirmed at employer': "annonce non confirmée chez l'employeur : recharge la page, puis réessaie",
};
const FOLLOWUPS_HEADER = '# Follow-ups\n\n| # | App# | Date | Company | Role | Channel | Contact | Notes |\n|---|------|------|---------|------|---------|---------|-------|\n';
const cell = (v) => String(v ?? '').replace(/[|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

// « J'ai relancé » requests of one run: lines inserted into data/follow-ups.md, written once.
function followupsSession(writeText = writeTextAtomic) {
  let file = null;
  let lines = null;
  let changed = false;
  let readError = null;
  const seen = new Set();
  return {
    /** Adds the follow-up line of one request (a repeat of the same ref and Paris day adds nothing): null, or the reason it was refused. */
    apply(data, { company, role }) {
      if (readError) return readError;
      if (!lines) {
        try {
          file = join(getCareerOpsRoot(), 'data', 'follow-ups.md');
          lines = (existsSync(file) ? readFileSync(file, 'utf8') : FOLLOWUPS_HEADER).split('\n');
        } catch (e) {
          readError = short(`cannot read data/follow-ups.md: ${e.message}`);
          return readError;
        }
      }
      const day = parisDay(data.created_at);
      const key = `${data.ref}|${day}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const nums = parseFollowups(lines.join('\n')).map((e) => e.num).filter((n) => Number.isInteger(n));
      const n = nums.length ? Math.max(...nums) + 1 : 1;
      const row = `| ${n} | ${data.ref} | ${day} | ${cell(company)} | ${cell(role)} | Other |  | Relance faite (Cap) |`;
      let last = -1;
      lines.forEach((l, i) => { if (l.startsWith('|')) last = i; });
      if (last < 0) {
        // No table yet: put the header before the row, after any text already there.
        const body = lines.join('\n').replace(/\n*$/, '');
        lines = `${body ? `${body}\n\n` : ''}${FOLLOWUPS_HEADER}${row}\n`.split('\n');
      } else {
        lines.splice(last + 1, 0, row);
      }
      changed = true;
      return null;
    },
    save() {
      if (!changed) return null;
      try {
        writeText(file, lines.join('\n'));
        return null;
      } catch (e) {
        return short(`cannot write data/follow-ups.md: ${e.message}`);
      }
    },
  };
}

// « Remettre » / « Écarter » requests of one run: par_candidat of data/cap-offres.json, written once. The most recent
// created_at wins (requests run in that order; an older request never overwrites a newer choice already stored).
function capSession(writeReg = writeCapOffres) {
  let root = null;
  let reg = null;
  let changed = false;
  let readError = null;
  return {
    apply(data) {
      if (readError) return readError;
      if (!reg) {
        try { root = getCareerOpsRoot(); reg = readCapOffresForWrite(root); } catch (e) {
          readError = short(`cannot read data/cap-offres.json: ${e.message}`);
          return readError;
        }
      }
      const item = itemOf(reg, data.ref);
      const cur = item.tri.par_candidat;
      if (cur && Date.parse(cur.at) > Date.parse(data.created_at)) return null;
      item.tri.par_candidat = { verdict: SORT_VERDICT[data.type], at: data.created_at };
      changed = true;
      return null;
    },
    save() {
      if (!changed) return null;
      try {
        writeReg(root, reg);
        return null;
      } catch (e) {
        return short(`cannot write data/cap-offres.json: ${e.message}`);
      }
    },
  };
}

// The posting keys already in the tracker: the URL of its rows and the **URL:** of the reports they link.
function trackedKeys(root) {
  const tracked = new Set();
  const content = trackerContent();
  const colmap = resolveColumns(content.split('\n'));
  for (const l of content.split('\n')) {
    const row = parseTrackerRow(l, colmap);
    const k = row && row.url ? keyOf(row.url) : null;
    if (k) tracked.add(k);
  }
  for (const r of loadInput(root).rows) { const k = r.url ? keyOf(r.url) : null; if (k) tracked.add(k); }
  return tracked;
}

const oneLineText = (v) => String(v ?? '').replace(/[\s\p{Cc}|]+/gu, ' ').trim().slice(0, 120);
const ANY_HEADING = /^#{1,6}\s/;

// « Remettre dans la liste » requests of one run: lines added to data/pipeline.md, written once.
// A URL already Pending in the file (this run's lines included) is refused, so two identical requests add one line.
function pipelineSession(writeText = writeTextAtomic) {
  let file = null;
  let eol = '\n';
  let lines = null;
  let changed = false;
  let readError = null;
  let discards = null;
  let scan = null;
  let tracked = null;
  const load = () => {
    if (readError || lines) return;
    try {
      const root = getCareerOpsRoot();
      file = join(root, 'data', 'pipeline.md');
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '# Pipeline\n\n## Pending\n';
      eol = text.includes('\r\n') ? '\r\n' : '\n';
      lines = text.replace(/(\r?\n)+$/, '').split(/\r?\n/);
      const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
      discards = new Set(read(join(root, 'data', 'discard.log')).split(/\r?\n/)
        .map((l) => l.split('\t')).filter((c) => c.length >= 3).map((c) => keyOf(c[1].trim())).filter(Boolean));
      scan = scanIndex(read(join(root, 'data', 'scan-history.tsv')));
      tracked = trackedKeys(root);
    } catch (e) {
      readError = short(`cannot read data/pipeline.md or its sources: ${e.message}`);
    }
  };
  return {
    /** Adds the line of one request: null, or the reason it was refused. */
    apply(data) {
      load();
      if (readError) return readError;
      const key = keyOf(data.url);
      if (!discards.has(key)) return 'not in discard log';
      if (tracked.has(key) || pendingKeys(lines.join('\n')).has(key)) return 'already in pipeline';
      const s = scan.get(key);
      const company = s ? oneLineText(s.company) : '';
      const role = s ? oneLineText(s.title) : '';
      const line = `- [ ] ${data.url}${company ? ` | ${company}${role ? ` | ${role}` : ''}` : ''}`;
      // After the last pending line of the pending section (any language); else at its end; with no pending section,
      // just before the processed one; else at the end of the file.
      const start = lines.findIndex((l) => sectionKind(l) === 'pending');
      let at = lines.length;
      if (start >= 0) {
        let end = lines.length;
        for (let i = start + 1; i < lines.length; i++) if (ANY_HEADING.test(lines[i])) { end = i; break; }
        let last = start;
        for (let i = start + 1; i < end; i++) if (/^\s*-\s*\[ \]/.test(lines[i])) last = i;
        if (last === start) for (let i = start + 1; i < end; i++) if (lines[i].trim()) last = i;
        at = last + 1;
      }
      const processed = start < 0 ? lines.findIndex((l) => sectionKind(l) === 'processed') : -1;
      if (processed >= 0) lines.splice(processed, 0, line, '');
      else lines.splice(at, 0, line);
      changed = true;
      return null;
    },
    save() {
      if (!changed) return null;
      try {
        writeText(file, `${lines.join(eol)}${eol}`);
        return null;
      } catch (e) {
        return short(`cannot write data/pipeline.md: ${e.message}`);
      }
    },
  };
}

const OPEN_ANALYSIS = new Set(['en_attente', 'en_cours']);

// « Analyser cette offre » requests of one run: data/cap-analyses.json, keyed by the request id, written once.
// A URL already asked for (en_attente / en_cours, this run's requests included) or already in the tracker is refused;
// a texte_requis item asked again with a text goes back to en_attente with that text.
function analysesSession(writeReg = writeCapAnalyses) {
  let root = null;
  let reg = null;
  let tracked = null;
  let changed = false;
  let readError = null;
  return {
    apply(data, id) {
      if (readError) return readError;
      if (!reg) {
        try { root = getCareerOpsRoot(); reg = readCapAnalyses(root); } catch (e) {
          readError = short(`cannot read data/cap-analyses.json: ${e.message}`);
          return readError;
        }
      }
      if (!tracked) {
        try { tracked = trackedKeys(root); } catch (e) { return short(`cannot read the tracker or reports: ${e.message}`); }
      }
      const key = keyOf(data.url);
      if (tracked.has(key)) return 'already in tracker';
      const same = Object.entries(reg.items).filter(([, it]) => keyOf(it.url) === key);
      if (same.some(([, it]) => OPEN_ANALYSIS.has(it.state))) return 'already requested';
      const text = typeof data.text === 'string' ? data.text : null;
      const waiting = text ? same.find(([, it]) => it.state === 'texte_requis') : null;
      if (waiting) {
        Object.assign(waiting[1], { text, state: 'en_attente', raison: null });
      } else {
        reg.items[id] = { url: data.url, text, requested_at: data.created_at, state: 'en_attente', num: null, raison: null };
      }
      changed = true;
      return null;
    },
    save() {
      if (!changed) return null;
      try {
        writeReg(root, reg);
        return null;
      } catch (e) {
        return short(`cannot write data/cap-analyses.json: ${e.message}`);
      }
    },
  };
}

// Form-kit answers of one run: data/form-kit.json ({schema: 1, values}), written once. Requests run oldest first, so the
// newest created_at wins per key.
function kitSession(writeText = writeTextAtomic) {
  let file = null;
  let doc = null;
  let changed = false;
  let readError = null;
  return {
    apply(data) {
      if (readError) return readError;
      if (!doc) {
        try {
          file = join(getCareerOpsRoot(), 'data', 'form-kit.json');
          doc = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { schema: 1, values: {} };
          if (!isObj(doc) || doc.schema !== 1 || !isObj(doc.values)) throw new Error('not {schema: 1, values: {}}');
        } catch (e) {
          doc = null;
          readError = short(`cannot read data/form-kit.json: ${e.message}`);
          return readError;
        }
      }
      doc.values[data.key] = data.value.trim();
      changed = true;
      return null;
    },
    save() {
      if (!changed) return null;
      try {
        writeText(file, `${JSON.stringify(doc, null, 2)}\n`);
        return null;
      } catch (e) {
        return short(`cannot write data/form-kit.json: ${e.message}`);
      }
    },
  };
}

// « Faire réparer » / « Annuler » requests of one run: data/depannage-a-faire.json, written once. A request id already
// queued is not queued again; a full queue (20) refuses the request; an unreadable queue refuses them all, untouched.
function queueSession(writeQ = writeQueue) {
  let root = null;
  let doc = null;
  let changed = false;
  let readError = null;
  return {
    apply(data, id) {
      const requestId = typeof id === 'string' ? docId(id) : '';
      if (!REQUEST_ID.test(requestId)) return 'identifiant de demande illisible';
      if (readError) return readError;
      if (!doc) {
        try { root = getCareerOpsRoot(); doc = readQueue(root); } catch (e) {
          readError = short(`cannot read data/depannage-a-faire.json: ${e.message}`);
          return readError;
        }
      }
      const item = { request_id: requestId, type: data.type, at: new Date(Date.parse(data.created_at)).toISOString(),
        ...(data.type === 'depanner' ? { souci: data.souci } : { id: data.id }) };
      try {
        if (enqueue(doc, item) === 'added') changed = true;
      } catch (e) {
        return e && e.code === 'QUEUE_FULL' ? 'file de dépannage pleine' : short(e.message);
      }
      return null;
    },
    save() {
      if (!changed) return null;
      try {
        writeQ(root, doc);
        return null;
      } catch (e) {
        return short(`cannot write data/depannage-a-faire.json: ${e.message}`);
      }
    },
  };
}

// The tracker row of a ref: {status, company, role}, or null.
function trackerRow(ref) {
  const content = trackerContent();
  const status = trackerStatusByNum(content).get(ref) ?? null;
  const lines = content.split('\n');
  const colmap = resolveColumns(lines);
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (row && row.num === ref) return { status, company: row.company, role: row.role };
  }
  return null;
}

async function applyOne(entry, dryRun, { dossiers, prep, followups, cap, pipeline, analyses, kit, queue }) {
  const id = entry.id;
  const data = entry.data;
  const reject = (reason, seen) => ({ id, state: 'rejected', reason, applied_at: null, ...(seen ? { from_status_seen: seen } : {}) });
  const invalid = validate(data);
  if (invalid) return reject(invalid);

  const done = () => ({ id, state: dryRun ? 'would_apply' : 'applied', reason: null, applied_at: dryRun ? null : new Date().toISOString() });
  if (isDossierType(data.type)) {
    const refused = dossiers.apply(data);
    if (refused) return reject(refused);
    return done();
  }
  if (data.type === 'preparer') {
    const row = trackerRow(data.ref);
    if (!row) return reject('row not found');
    if (row.status !== 'Evaluated') return reject('only an evaluated offer can be prepared');
    const d = dossiers.dossier(data.ref);
    if (d && PREPARED.has(d.state)) return reject('dossier already prepared');
    let unprepared;
    // force_unconfirmed: only the strict boolean true counts; any other value is ignored, never an error.
    try { unprepared = prep.unpreparable(data.ref, data.force_unconfirmed === true); } catch (e) { unprepared = short(`cannot read the tracker or reports: ${e.message}`); }
    if (unprepared) return reject(unprepared);
    prep.apply(data);
    return done();
  }
  if (Object.hasOwn(SORT_VERDICT, data.type)) {
    const row = trackerRow(data.ref);
    if (!row) return reject('row not found');
    if (row.status !== 'Evaluated') return reject('only an evaluated offer can be sorted');
    const refused = cap.apply(data);
    if (refused) return reject(refused);
    return done();
  }
  if (data.type === 'remettre_url') {
    const refused = pipeline.apply(data);
    if (refused) return reject(refused);
    return done();
  }
  if (data.type === 'analyser' || data.type === 'kit') {
    const refused = data.type === 'analyser' ? analyses.apply(data, id) : kit.apply(data);
    if (refused) return reject(refused);
    return done();
  }
  if (data.type === 'annuler_correction') {
    let found;
    try { found = readCorrections(getCareerOpsRoot()).items.find((c) => c.id === data.id); } catch (e) {
      return reject(short(`cannot read data/corrections.json: ${e.message}`));
    }
    if (!found) return reject('correction introuvable');
    if (found.type !== 'code' || found.etat !== 'en_service' || !found.sha) return reject('correction non annulable');
  }
  if (data.type === 'depanner' || data.type === 'annuler_correction') {
    const refused = queue.apply(data, id);
    if (refused) return reject(refused);
    return done();
  }
  if (data.type === 'relance') {
    const row = trackerRow(data.ref);
    if (!row) return reject('row not found');
    if (!SENT.has(row.status)) return reject('not sent yet');
    const refused = followups.apply(data, row);
    if (refused) return reject(refused);
    return done();
  }

  let toStatus = data.to_status;
  if (data.type === 'note') {
    toStatus = currentStatus(data.ref);
    if (!CANONICAL_STATUSES.includes(toStatus)) return reject('row not found or status unknown');
  }
  const args = [SET_STATUS, '--row', String(data.ref), toStatus, '--on', parisDay(data.created_at), '--source', 'web', '--json'];
  // The status the page saw when the request was made: set-status refuses (under its lock) when the row moved since.
  if (data.type === 'status') args.push('--expect-status', data.from_status);
  if (data.note) args.push(`--note=${data.note}`);
  if (dryRun) args.push('--dry-run');
  try {
    // TZ: set-status compares --on with its LOCAL today; the request day is a Paris day.
    const { stdout } = await execFileP(process.execPath, args, { cwd: PROJECT_ROOT, env: { ...process.env, TZ }, maxBuffer: 4 * 1024 * 1024 });
    const res = lastJson(stdout);
    const seen = res && typeof res.oldStatus === 'string' ? res.oldStatus : null;
    return {
      id, state: dryRun ? 'would_apply' : 'applied', reason: null, applied_at: dryRun ? null : new Date().toISOString(),
      ...(seen ? { from_status_seen: seen } : {}),
    };
  } catch (err) {
    const res = lastJson(err.stdout);
    const reason = res && res.error;
    const seen = res && typeof res.currentStatus === 'string' ? res.currentStatus : null;
    return reject(short(reason || err.stderr || err.message), seen);
  }
}

const createdKey = (e) => (isObj(e.data) && typeof e.data.created_at === 'string' ? e.data.created_at : '');
function byCreated(a, b) {
  const x = createdKey(a), y = createdKey(b);
  if (x !== y) return x < y ? -1 : 1;
  const i = String(a.id ?? ''), j = String(b.id ?? '');
  return i < j ? -1 : i > j ? 1 : 0;
}

/**
 * Pending entries only, oldest first. Returns the results in the order they were applied.
 * writeStore(root, store) writes the dossier store at the end of the run (default writeDossiers; injectable for tests).
 */
export async function applyRequests(entries, { dryRun = false, writeStore = writeDossiers, writePrep = writePrepRequests, writeFollowups = writeTextAtomic, writeCapOffres: writeCap = writeCapOffres, writePipeline = writeTextAtomic, writeCapAnalyses: writeAnalyses = writeCapAnalyses, writeFormKit = writeTextAtomic, writeDepannageQueue = writeQueue } = {}) {
  const pending = (Array.isArray(entries) ? entries : [])
    .filter((e) => isObj(e) && isObj(e.data) && e.data.state === 'pending')
    .sort(byCreated);
  const sessions = { dossiers: dossierSession(writeStore), prep: prepSession(writePrep), followups: followupsSession(writeFollowups), cap: capSession(writeCap), pipeline: pipelineSession(writePipeline), analyses: analysesSession(writeAnalyses), kit: kitSession(writeFormKit), queue: queueSession(writeDepannageQueue) };
  const sessionOf = (type) => (isDossierType(type) ? sessions.dossiers : type === 'preparer' ? sessions.prep : type === 'relance' ? sessions.followups : Object.hasOwn(SORT_VERDICT, type) ? sessions.cap : type === 'remettre_url' ? sessions.pipeline : type === 'analyser' ? sessions.analyses : type === 'kit' ? sessions.kit : type === 'depanner' || type === 'annuler_correction' ? sessions.queue : null);
  const out = [];
  for (const entry of pending) out.push({ result: await applyOne(entry, dryRun, sessions), version: entry.version });
  if (!dryRun) {
    try { sessions.dossiers.purgeClosed(trackerStatusByNum(trackerContent())); } catch { /* unreadable store: nothing to purge */ }
    const errors = new Map(Object.values(sessions).map((s) => [s, s.save()]));
    // Nothing of a failed session reached its file: its requests were not applied after all.
    out.forEach((a, i) => {
      const err = errors.get(sessionOf(pending[i].data.type));
      if (err && a.result.state === 'applied') a.result = { id: a.result.id, state: 'rejected', reason: err, applied_at: null };
    });
  }
  return out;
}

const docId = (id) => String(id).replace(/^requests\//, '');

/** db_write ops for the results: merge the result fields only, guarded by the version that was read. */
export function writeBackOps(applied) {
  return applied.map(({ result, version }) => {
    const data = { state: result.state, reason: result.reason, applied_at: result.applied_at };
    if (result.from_status_seen) data.from_status_seen = result.from_status_seen;
    const op = { op: 'merge', path: `requests/${docId(result.id)}`, data };
    if (version !== undefined && version !== null) op.ifVersion = version;
    return op;
  });
}

export function toBatches(ops, size = MAX_OPS) {
  const out = [];
  for (let i = 0; i < ops.length; i += size) out.push(ops.slice(i, i + size));
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--in');
  if (i < 0 || !argv[i + 1]) {
    console.error('Usage: node apply-requests.mjs --in <db_query output or JSON array> [--dry-run]');
    process.exit(1);
  }
  let text;
  try { text = readFileSync(argv[i + 1], 'utf8'); } catch (e) {
    console.error(`cannot read requests: ${e.message}`);
    process.exit(1);
  }
  const dryRun = argv.includes('--dry-run');
  const applied = await applyRequests(parseInput(text), { dryRun });
  const results = applied.map((a) => a.result);
  const ops = dryRun ? [] : writeBackOps(applied.filter((a) => typeof a.result.id === 'string' && a.result.id));
  const missing = dryRun ? [] : ops.filter((o) => !('ifVersion' in o)).map((o) => o.path);
  const out = { ops, batches: toBatches(ops), results };
  if (missing.length) out.warnings = [`no version in the input for ${missing.join(', ')}: db_write refuses these ops; read the requests with db_query`];
  console.log(JSON.stringify(out));
}
