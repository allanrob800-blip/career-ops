#!/usr/bin/env node
// Company sheets (extensions/agents/README.md › « Mémoire partagée »): one Markdown note per company of the tracker,
// {DATA_ROOT}/data/entreprises/{slug}.md, that links everything career-ops holds about it (tracker rows, reports,
// dossiers, follow-up, interview prep, journal entries), plus data/entreprises/_index.md listing the companies.
// An agent reads the sheet before working on a company. Every section is generated again from the files, except
// « ## Notes » and what follows it, which belong to the candidate and are kept as they are.
//   node extensions/agents/fiche-entreprise.mjs --all
//   node extensions/agents/fiche-entreprise.mjs --company "<name>"
//   node extensions/agents/fiche-entreprise.mjs --path "<name>"     (prints the sheet path, writes nothing)
// A sheet whose content did not change is not rewritten.
import { readFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, resolveTrackerPath } from '../../path-resolver.mjs';
import { resolveColumns, parseTrackerRow, extractTrackerReportNumbers } from '../../tracker-parse.mjs';
import { trackerStatusByNum } from '../../stats.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { writeFileAtomic } from '../../tracker-utils.mjs';
import { readDossiers } from './lib/dossiers.mjs';
import { validateProposals, validateRelances } from './lib/suivi-files.mjs';
import { companySlug, fold } from './lib/company.mjs';
import { journalEntries, parisStamp } from './journal.mjs';

export const FICHES_DIR = join('data', 'entreprises');
export const NOTES_HEADING = '## Notes';
const DEFAULT_NOTES = `${NOTES_HEADING}\n\n_(À vous : contacts, impressions, ce qui ne rentre nulle part ailleurs. Cette section n'est jamais réécrite par le script.)_\n`;
const JOURNAL_DAYS = 120;
const JOURNAL_MAX = 20;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim() || '—';
const dayOf = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
const safeRel = (p) => typeof p === 'string' && p !== '' && !p.split(/[\\/]/).includes('..') && !p.startsWith('/');
const up = (p) => `../../${p}`;

/** The candidate's part of an existing sheet: the `## Notes` line and everything after it, or the default block. */
export function keepNotes(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  const i = lines.findIndex((l) => l.trimEnd() === NOTES_HEADING);
  if (i < 0) return DEFAULT_NOTES;
  const kept = lines.slice(i).join('\n');
  return kept.endsWith('\n') ? kept : `${kept}\n`;
}

function dossierLine(num, d) {
  const parts = [];
  if (d.state === 'pret') {
    const when = dayOf(d.prepared_at);
    parts.push(`prêt${when ? ` (${when})` : ''}, ${dayOf(d.validated_at) ? `validé pour envoi le ${dayOf(d.validated_at)}` : 'pas encore validé pour envoi'}`);
  } else if (d.state === 'a_verifier') {
    const reasons = isObj(d.check) && Array.isArray(d.check.reasons) ? d.check.reasons.filter((r) => typeof r === 'string') : [];
    parts.push(`à vérifier${reasons.length ? ` (${reasons.join(' ; ')})` : ''}`);
  } else if (d.state === 'a_refaire') {
    parts.push('à refaire (retouche demandée)');
  } else {
    parts.push(String(d.state ?? 'état inconnu'));
  }
  if (isObj(d.cv) && safeRel(d.cv.pdf)) parts.push(`CV [PDF](${up(d.cv.pdf)})`);
  const l = isObj(d.letter) ? d.letter : null;
  if (l?.state === 'prete' && safeRel(l.pdf)) parts.push(`lettre [PDF](${up(l.pdf)})`);
  else if (l?.state === 'a_completer') parts.push(typeof l.why === 'string' && l.why.trim() ? 'lettre à écrire (réponse reçue)' : 'lettre en attente de « Pourquoi cette entreprise ? »');
  if (safeRel(d.strategy)) parts.push(`stratégie [fiche](${up(d.strategy)})`);
  const out = [`- #${num} : ${parts.join(' ; ')}`];
  for (const r of Array.isArray(d.retouches) ? d.retouches : []) {
    if (isObj(r) && typeof r.text === 'string' && r.done_at == null) out.push(`  - retouche demandée : ${r.text.replace(/\s+/g, ' ').trim()}`);
  }
  return out;
}

/**
 * The Markdown of one sheet. rows: [{num, date, role, score, status, report}] (report: path from the data root or
 * null); dossiers: data/dossiers.json `dossiers`; relances: {"<num>": {generated_at}}; proposals: [{ref, to_status,
 * evidence: {date, subject}}]; prepFiles: paths from the data root; journal: [{day, time, who, title}], newest first;
 * notes: the kept `## Notes` block. Sections with nothing to show are left out, except the applications and the notes.
 */
export function buildFiche({ name, slug, rows, dossiers = {}, relances = {}, proposals = [], prepFiles = [], journal = [], notes = DEFAULT_NOTES }) {
  const nums = new Set(rows.map((r) => r.num));
  const out = [`# ${name.replace(/\s+/g, ' ').trim()}`, '',
    `<!-- Fiche générée par extensions/agents/fiche-entreprise.mjs depuis les fichiers de career-ops. Tout est réécrit à chaque génération, sauf la section « Notes ». -->`, '',
    '## Candidatures', '', '| # | Date | Poste | Note | Statut | Rapport |', '|---|---|---|---|---|---|'];
  for (const r of rows) {
    const rep = r.report ? `[${String(parseInt(r.report.split('/').pop(), 10)).padStart(3, '0')}](${up(r.report)})` : '—';
    out.push(`| ${r.num} | ${cell(r.date)} | ${cell(r.role)} | ${cell(r.score)} | ${cell(r.status)} | ${rep} |`);
  }
  const section = (title, lines) => { if (lines.length) out.push('', `## ${title}`, '', ...lines); };
  section('Dossiers', rows.filter((r) => isObj(dossiers[String(r.num)])).flatMap((r) => dossierLine(r.num, dossiers[String(r.num)])));
  section('Suivi', [
    ...rows.filter((r) => isObj(relances[String(r.num)])).map((r) => {
      const when = dayOf(relances[String(r.num)].generated_at);
      return `- #${r.num} : relance prête${when ? ` (${when})` : ''}`;
    }),
    ...proposals.filter((p) => nums.has(p.ref)).map((p) => {
      const ev = isObj(p.evidence) ? p.evidence : {};
      return `- #${p.ref} : statut proposé → ${p.to_status} (e-mail du ${dayOf(ev.date) ?? '?'}, « ${String(ev.subject ?? '').replace(/\s+/g, ' ').trim()} »)`;
    }),
  ]);
  section('Entretiens', prepFiles.map((f) => `- [${f.split('/').pop()}](${up(f)})`));
  section('Journal', journal.map((e) => `- ${e.day} ${e.time} · ${e.who} · ${e.title} ([journal](../journal/${e.day}.md))`));
  out.push('', notes.replace(/\n+$/, ''), '');
  return out.join('\n');
}

const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const readJson = (p) => { const t = read(p); return t ? JSON.parse(t) : null; };

// Tracker rows grouped by company slug: Map(slug → {name, rows}), rows by number, name from the latest row.
function loadCompanies(root) {
  const content = read(resolveTrackerPath(root));
  const lines = content.replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines);
  const statusByNum = trackerStatusByNum(content);
  const reportsDir = join(root, 'reports');
  const reportFiles = existsSync(reportsDir) ? readdirSync(reportsDir).filter((f) => /^\d+-.*\.md$/.test(f)).sort() : [];
  const companies = new Map();
  for (const row of lines.map((l) => parseTrackerRow(l, colmap)).filter(Boolean)) {
    const { slug, name, alias } = identityOf(row.company, row.via);
    if (!slug) continue;
    const reportNum = extractTrackerReportNumbers(row.report, row.notes)[0] ?? null;
    const file = reportNum != null ? reportFiles.find((f) => parseInt(f, 10) === reportNum) : null;
    const entry = companies.get(slug) ?? { slug, name, alias, rows: [], lastNum: -Infinity };
    if (row.num > entry.lastNum) { entry.name = name; entry.alias = alias; entry.lastNum = row.num; }
    entry.rows.push({ num: row.num, date: row.date, role: row.role, score: row.score,
      status: statusByNum.get(row.num) ?? row.status, report: file ? `reports/${file}` : null });
    companies.set(slug, entry);
  }
  for (const c of companies.values()) {
    c.rows.sort((a, b) => a.num - b.num);
    c.name = String(c.name).trim();
  }
  return companies;
}

/**
 * The sheet identity of a tracker row: {slug, name, alias}. An undisclosed employer (Company `?` or any name without a
 * letter or digit) is filed under the agency it came through (Via): slug `via-{agency}`, name `? (via {agency})`, and
 * journal entries are matched on the agency's name (alias). slug is null when neither gives a name.
 */
export function identityOf(company, via) {
  const slug = companySlug(company);
  if (slug) return { slug, name: String(company).trim(), alias: null };
  const agency = typeof via === 'string' && !/^[-—–\s]*$/.test(via) ? via.trim() : '';
  const viaSlug = agency ? companySlug(`via ${agency}`) : null;
  return viaSlug && viaSlug !== 'via' ? { slug: viaSlug, name: `? (via ${agency})`, alias: agency } : { slug: null, name: null, alias: null };
}

// Journal entries about a company: those that link its sheet, or name it (or its agency) as a whole word. Newest first.
function journalFor(entries, { slug, name, alias }) {
  const word = fold(alias ?? name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = word ? new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`) : null;
  return entries
    .filter((e) => e.body.includes(`(../entreprises/${slug}.md)`) || (re && re.test(fold(`${e.title}\n${e.body}`))))
    .sort((a, b) => b.day.localeCompare(a.day) || b.time.localeCompare(a.time))
    .slice(0, JOURNAL_MAX)
    .map(({ day, time, who, title }) => ({ day, time, who, title }));
}

function writeIfChanged(root, rel, text) {
  const abs = join(root, rel);
  if (read(abs) === text) return false;
  mkdirSync(join(root, FICHES_DIR), { recursive: true });
  writeFileAtomic(abs, text);
  return true;
}

const sheetPath = (slug) => `${FICHES_DIR.split('\\').join('/')}/${slug}.md`;

/**
 * Writes the sheet of every tracker company (or only `only`, a slug) and, for all companies, the index. Returns
 * {written: [paths from the data root]}; unchanged files are not written. Throws when `only` is not in the tracker.
 */
export function writeFiches(root, { only = null, today = parisStamp(new Date()).day } = {}) {
  const companies = loadCompanies(root);
  if (only && !companies.has(only)) throw new Error(`company "${only}" is not in the tracker`);
  const store = readDossiers(root);
  const relJson = readJson(join(root, 'data', 'relances.json'));
  const relValid = relJson ? validateRelances(relJson) : {};
  const relances = Object.fromEntries(Object.keys(relValid).map((k) => [k, { generated_at: relJson.items[k]?.generated_at ?? null }]));
  const propJson = readJson(join(root, 'data', 'proposals.json'));
  const proposals = propJson ? validateProposals(propJson) : [];
  const prepDir = join(root, 'interview-prep');
  const prepAll = existsSync(prepDir) ? readdirSync(prepDir).filter((f) => f.endsWith('.md') && f !== 'story-bank.md').sort() : [];
  const entries = journalEntries(root, { days: JOURNAL_DAYS, today });
  const written = [];
  for (const c of companies.values()) {
    if (only && c.slug !== only) continue;
    const rel = sheetPath(c.slug);
    const text = buildFiche({
      name: c.name, slug: c.slug, rows: c.rows, dossiers: store.dossiers ?? {}, relances, proposals,
      prepFiles: prepAll.filter((f) => f === `${c.slug}.md` || f.startsWith(`${c.slug}-`)).map((f) => `interview-prep/${f}`),
      journal: journalFor(entries, c), notes: keepNotes(read(join(root, rel))),
    });
    if (writeIfChanged(root, rel, text)) written.push(rel);
  }
  if (!only) {
    const list = [...companies.values()].sort((a, b) => fold(a.name).localeCompare(fold(b.name)));
    const index = ['# Entreprises', '',
      '<!-- Généré par extensions/agents/fiche-entreprise.mjs : une ligne par entreprise du tracker, avec sa fiche. -->', '',
      '| Entreprise | Candidatures | Dernier statut |', '|---|---|---|',
      ...list.map((c) => {
        const last = c.rows[c.rows.length - 1];
        return `| [${cell(c.name)}](${c.slug}.md) | ${c.rows.length} | ${cell(last.status)} (#${last.num}) |`;
      }), ''].join('\n');
    const rel = sheetPath('_index');
    if (writeIfChanged(root, rel, index)) written.push(rel);
  }
  return { written };
}


const USAGE = 'Usage: node extensions/agents/fiche-entreprise.mjs --all | --company "<name>" [--via "<agency>"] | --path "<name>" [--via "<agency>"]';

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  const [flag, value, viaFlag, viaValue, extra] = argv;
  const withVia = viaFlag === '--via' && typeof viaValue === 'string';
  const named = (flag === '--company' || flag === '--path') && typeof value === 'string' && extra === undefined
    && (viaFlag === undefined || withVia);
  if (!(flag === '--all' && value === undefined) && !named) {
    console.error(USAGE);
    process.exit(1);
  }
  const slug = named ? identityOf(value, withVia ? viaValue : null).slug : null;
  if (named && !slug) {
    console.error('company name has no letters or digits (an undisclosed employer needs --via "<agency>")');
    process.exit(1);
  }
  if (flag === '--path') {
    console.log(sheetPath(slug));
    process.exit(0);
  }
  try {
    console.log(JSON.stringify(writeFiches(getCareerOpsRoot(), { only: slug })));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
