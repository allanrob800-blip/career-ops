#!/usr/bin/env node
// The shared journal (extensions/agents/README.md › « Mémoire partagée »): one Markdown file per Paris day,
// {DATA_ROOT}/data/journal/YYYY-MM-DD.md, appended to by every session that works for the candidate (the cloud
// routine, the Mac, a conversation), so each one can read what the others did.
//   node extensions/agents/journal.mjs add --who <writer> --title "<one line>" [--company "<name>"]… [--detail "<text>" | --detail-file <file>]
//   node extensions/agents/journal.mjs index [--days 3] [--json]
//   node extensions/agents/journal.mjs search "<term>" [--days 60] [--json]
// Entries are only ever appended: the file merges cleanly with git's union driver (data/journal/*.md merge=union).
import { readFileSync, existsSync, readdirSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { isMainModule } from '../../lib/is-main-module.mjs';
import { companySlug, fold } from './lib/company.mjs';

export const JOURNAL_DIR = join('data', 'journal');
const TITLE_MAX = 120;
const DETAIL_MAX = 4000;
const WHO = /^[a-z][a-z0-9-]{1,30}$/;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const HEADING = /^## (\d{2}:\d{2}) · ([a-z][a-z0-9-]{1,30}) · (.*)$/;
const CONTROL_BUT_LINES = /[^\P{Cc}\n\t]/gu;

const stampFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
/** {day: 'YYYY-MM-DD', time: 'HH:MM'} of a Date, in Europe/Paris. */
export function parisStamp(date) {
  const p = Object.fromEntries(stampFmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

const oneLine = (s) => String(s ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
const bound = (s, max) => {
  const cps = [...s];
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : s;
};

/**
 * One journal entry: `## HH:MM · who · title`, a line of links to the company sheets when `companies` is given,
 * then the detail. The title is put on one line (leading #s dropped) and bounded to 120 characters; a detail line
 * that would read as a heading is escaped. Throws on a writer outside [a-z0-9-], an empty title or a detail over
 * 4000 characters.
 */
export function formatEntry({ time, who, title, companies = [], detail = '' }) {
  if (typeof who !== 'string' || !WHO.test(who)) throw new TypeError('who must be a short lower-case word (routine, mac, conversation…)');
  const t = bound(oneLine(title).replace(/^#+\s*/, ''), TITLE_MAX);
  if (!t) throw new TypeError('title must not be empty');
  const d = String(detail ?? '').replace(/\r\n?/g, '\n').replace(CONTROL_BUT_LINES, '').trim();
  if ([...d].length > DETAIL_MAX) throw new TypeError(`detail must be at most ${DETAIL_MAX} characters`);
  const parts = [`## ${time} · ${who} · ${t}`, ''];
  const links = [];
  for (const name of companies) {
    const label = oneLine(name);
    const slug = companySlug(label);
    if (slug && !links.some((l) => l.includes(`(../entreprises/${slug}.md)`))) links.push(`[${label}](../entreprises/${slug}.md)`);
  }
  if (links.length) parts.push(`Entreprises : ${links.join(', ')}`, '');
  if (d) parts.push(d.replace(/^(#{1,6}\s)/gm, '\\$1'), '');
  return `${parts.join('\n').replace(/\n+$/, '')}\n`;
}

/** The entries of one journal file, in file order: [{time, who, title, body}]. */
export function parseJournal(text) {
  const entries = [];
  let cur = null;
  for (const line of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const m = HEADING.exec(line);
    if (m) {
      cur = { time: m[1], who: m[2], title: m[3], body: '' };
      entries.push(cur);
    } else if (cur) {
      cur.body += `${line}\n`;
    }
  }
  for (const e of entries) e.body = e.body.trim();
  return entries;
}

/** Appends one entry to the Paris day's file (created with its title). Returns {file, day, time}, file relative to root. */
export function addEntry(root, { who, title, companies, detail }, now = new Date()) {
  const { day, time } = parisStamp(now);
  const entry = formatEntry({ time, who, title, companies, detail });
  const dir = join(root, JOURNAL_DIR);
  mkdirSync(dir, { recursive: true });
  const rel = join(JOURNAL_DIR, `${day}.md`);
  const abs = join(root, rel);
  const head = existsSync(abs) ? '\n' : `# Journal du ${day}\n\n`;
  appendFileSync(abs, head + entry, 'utf8');
  return { file: rel.split('\\').join('/'), day, time };
}

const DAY_MS = 86_400_000;
// Day files of the last `days` days up to `today` (inclusive), newest first.
function dayFiles(root, days, today) {
  const dir = join(root, JOURNAL_DIR);
  if (!existsSync(dir)) return [];
  const from = new Date(Date.parse(`${today}T12:00:00Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return readdirSync(dir).map((f) => DAY_FILE.exec(f)?.[1]).filter((d) => d && d >= from && d <= today)
    .sort().reverse();
}

function entriesOf(root, days, today) {
  const out = [];
  for (const day of dayFiles(root, days, today)) {
    const text = readFileSync(join(root, JOURNAL_DIR, `${day}.md`), 'utf8');
    for (const e of parseJournal(text)) out.push({ day, ...e });
  }
  return out;
}

/** Every entry of the last `days` days up to `today`, with its body: [{day, time, who, title, body}], newest day first. */
export function journalEntries(root, { days = 60, today = parisStamp(new Date()).day } = {}) {
  return entriesOf(root, days, today);
}

/** The headings of the last `days` days, newest day first, file order within a day: [{day, time, who, title}]. */
export function journalIndex(root, { days = 3, today = parisStamp(new Date()).day } = {}) {
  return entriesOf(root, days, today).map(({ day, time, who, title }) => ({ day, time, who, title }));
}

/** Entries of the last `days` days whose title or body contains `term`, ignoring case and accents. */
export function searchJournal(root, term, { days = 60, today = parisStamp(new Date()).day } = {}) {
  const needle = fold(term).trim();
  if (!needle) return [];
  return entriesOf(root, days, today).filter((e) => fold(`${e.title}\n${e.body}`).includes(needle));
}

const USAGE = [
  'Usage: node extensions/agents/journal.mjs add --who <writer> --title "<one line>" [--company "<name>"]… [--detail "<text>" | --detail-file <file>]',
  '       node extensions/agents/journal.mjs index [--days N] [--json]',
  '       node extensions/agents/journal.mjs search "<term>" [--days N] [--json]',
].join('\n');

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { cmd, companies: [], json: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const v = rest[i + 1];
    if (a === '--json') o.json = true;
    else if (a === '--who' && v !== undefined) { o.who = v; i++; }
    else if (a === '--title' && v !== undefined) { o.title = v; i++; }
    else if (a === '--company' && v !== undefined) { o.companies.push(v); i++; }
    else if (a === '--detail' && v !== undefined) { o.detail = v; i++; }
    else if (a === '--detail-file' && v !== undefined) { o.detailFile = v; i++; }
    else if (a === '--days' && /^[1-9]\d{0,3}$/.test(v ?? '')) { o.days = parseInt(v, 10); i++; }
    else if (cmd === 'search' && o.term === undefined && !a.startsWith('--')) o.term = a;
    else return null;
  }
  if (cmd === 'add' && (!o.who || o.title === undefined || (o.detail !== undefined && o.detailFile))) return null;
  if (cmd === 'search' && !o.term) return null;
  if (!['add', 'index', 'search'].includes(cmd)) return null;
  return o;
}

const printEntries = (entries) => {
  let day = null;
  for (const e of entries) {
    if (e.day !== day) { day = e.day; console.log(day); }
    console.log(`  ${e.time} · ${e.who} · ${e.title}`);
  }
  if (!entries.length) console.log('(journal vide sur cette période)');
};

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  const o = parseArgs(argv);
  if (!o) {
    console.error(USAGE);
    process.exit(1);
  }
  const root = getCareerOpsRoot();
  try {
    if (o.cmd === 'add') {
      const detail = o.detailFile ? readFileSync(o.detailFile, 'utf8') : o.detail;
      console.log(JSON.stringify(addEntry(root, { who: o.who, title: o.title, companies: o.companies, detail })));
    } else if (o.cmd === 'index') {
      const entries = journalIndex(root, { days: o.days ?? 3 });
      if (o.json) console.log(JSON.stringify({ entries }));
      else printEntries(entries);
    } else {
      const entries = searchJournal(root, o.term, { days: o.days ?? 60 });
      if (o.json) console.log(JSON.stringify({ entries }));
      else for (const e of entries) console.log(`${e.day} ${e.time} · ${e.who} · ${e.title}\n${e.body ? `${e.body}\n` : ''}`);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
