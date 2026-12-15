// The mapping file written by the sending session (spec « Association »): for each field of the inspected form, the
// name of one source of the closed list (sources.mjs) and, for a choice, the option copied from the form. It holds
// no free text. `checkMapping` is the guard: it refuses unless every field is covered by a source that fits it, and
// builds the plan the sender follows. It never fixes a mapping and never guesses: when in doubt, it refuses.
//   readMapping(text) -> Mapping = {schema: 1, num, signature, fields: [{key, source, option?}]}  (throws when unreadable)
//   checkMapping(inspection, mapping, sources) -> {ok: true, plan: Step[]} | {ok: false, code, label}
//   Step = {key, label, role, type, action: 'fill'|'upload'|'select'|'check'|'skip', source, value?, file?, option?}
// `code` is a key of RAISONS (envois.mjs); `label` is the field's label for case_interdite and question, else ''.
import { salaryOption, noticeOption, sameChoice } from './sources.mjs';

const SCHEMA = 1;
const OPTION_MAX = 200;
const KEY_MAX = 300;
const FIELDS_MAX = 500;
const TOP = ['schema', 'num', 'signature', 'fields'];
const ENTRY = ['key', 'source', 'option'];
const TEXT_TYPES = new Set(['text', 'textarea', 'email', 'tel', 'number', 'url']);
const TEXT_SOURCE = /^(identite\.[a-z]+|message|reponse\.\d+|kit\.[a-z_]+|source|lettre\.texte)$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;

// null when `m` is a mapping of the exact shape, else the first problem found.
function shapeError(m) {
  if (!isObj(m)) return 'the mapping must be an object';
  const extra = Object.keys(m).find((k) => !TOP.includes(k));
  if (extra !== undefined) return `unknown property ${extra}`;
  if (m.schema !== SCHEMA) return `schema must be ${SCHEMA}`;
  if (!Number.isInteger(m.num) || m.num < 1) return 'num must be a positive integer';
  if (!str(m.signature, 64)) return 'signature must be a string';
  if (!Array.isArray(m.fields) || m.fields.length > FIELDS_MAX) return 'fields must be a list';
  for (const f of m.fields) {
    if (!isObj(f)) return 'a field must be an object';
    const bad = Object.keys(f).find((k) => !ENTRY.includes(k));
    if (bad !== undefined) return `unknown property ${bad} in a field`;
    if (!str(f.key, KEY_MAX)) return 'a field needs a key';
    if (!str(f.source, 60)) return 'a field needs a source';
    if (f.option !== undefined && !str(f.option, OPTION_MAX)) return `option must be a string of 1 to ${OPTION_MAX} characters`;
  }
  return null;
}

/** The mapping in `text` (JSON). Throws when it is not valid JSON, has another shape, a free-text property or a value of another type. */
export function readMapping(text) {
  const m = JSON.parse(String(text));
  const err = shapeError(m);
  if (err) throw new Error(`mapping refused: ${err}`);
  return {
    schema: m.schema, num: m.num, signature: m.signature,
    fields: m.fields.map((f) => (f.option === undefined ? { key: f.key, source: f.source } : { key: f.key, source: f.source, option: f.option })),
  };
}

const fail = (code, label = '') => ({ ok: false, code, label: String(label ?? '') });
const hasOptions = (f) => Array.isArray(f.options);
const isSingleBox = (f) => f.type === 'checkbox' && (!hasOptions(f) || f.options.length <= 1);
const isChoice = (f) => f.type === 'radio' || f.type === 'select' || f.type === 'combobox' || (f.type === 'checkbox' && !isSingleBox(f));

// The reason a mapping entry does not fit its field (rules 4 and 5), or null.
const IDENTITY_ROLE = { prenom: 'identite.prenom', nom: 'identite.nom', email: 'identite.email', telephone: 'identite.telephone', civilite: 'identite.civilite' };
const IDENTITY_SOURCES = new Set(Object.values(IDENTITY_ROLE));
const CURRENCY = /€|\beur|\$|£|\dk\b|\bk\b/i;

function fitError(f, e) {
  if (e.source === 'vide') return e.option === undefined ? null : 'vide takes no option';
  // The source suits the role of the field: an identity field takes its own identity source, a letter field the letter.
  if (IDENTITY_ROLE[f.role] && e.source !== IDENTITY_ROLE[f.role]) return 'an identity field takes its own identity source';
  if (IDENTITY_SOURCES.has(e.source) && IDENTITY_ROLE[f.role] !== e.source) return 'an identity source fills its own field only';
  if (f.role === 'lettre' && e.source !== 'lettre' && e.source !== 'lettre.texte') return 'a letter field takes the letter';
  if (e.source === 'kit.salary_digits' && isChoice(f) && !(hasOptions(f) && f.options.some((o) => CURRENCY.test(o)))) return 'salary digits only pick an amount option';
  if (e.source === 'consentement' && f.role !== 'consentement') return 'consentement only on a consent box';
  if (f.type === 'file') {
    if (e.option !== undefined) return 'a file takes no option';
    if (e.source === 'cv' && f.role === 'cv') return null;
    if (e.source === 'lettre' && f.role === 'lettre') return null;
    return 'a file takes the cv or the letter, each in its own field';
  }
  if (isSingleBox(f)) {
    if (f.role === 'consentement' && e.source === 'consentement' && e.option === undefined) return null;
    return 'a single box takes consentement on a consent box only';
  }
  if (isChoice(f)) {
    if (e.source === 'cv' || e.source === 'lettre' || e.source === 'consentement') return 'a file or a consent is not a choice';
    if (e.option === undefined) return 'a choice needs its option';
    if (!hasOptions(f) || !f.options.includes(e.option)) return 'the option is not in the form';
    return null;
  }
  if (TEXT_TYPES.has(f.type)) {
    if (e.option !== undefined) return 'a text field takes no option';
    return TEXT_SOURCE.test(e.source) ? null : 'this source does not fill a text field';
  }
  return `a field of type ${f.type} is not filled`;
}

// Rule 6: the option has to say what the source says.
function repeats(f, e, value) {
  if (!['kit.salary_digits', 'kit.notice'].includes(e.source) && f.options.filter((o) => sameChoice(o, value)).length !== 1) return false;
  if (e.source === 'kit.salary_digits') return salaryOption(f.options, value) === e.option;
  if (e.source === 'kit.notice') return noticeOption(f.options, value) === e.option;
  return sameChoice(e.option, value);
}

/** Checks `mapping` against the inspected form and the available sources (see the header for the rules, in order). */
export function checkMapping(inspection, mapping, sources) {
  if (!isObj(inspection) || !Array.isArray(inspection.fields) || !isObj(sources) || !isObj(sources.values)) return fail('illisible');
  if (inspection.verdict !== 'simple') return fail(typeof inspection.code === 'string' && inspection.code ? inspection.code : 'illisible', inspection.label);
  const fields = inspection.fields;
  if (fields.length === 0) return fail('illisible');
  if (shapeError(mapping)) return fail('illisible');
  const values = sources.values;

  // 1. The mapping is for this application and this form.
  if (mapping.num !== sources.num || typeof inspection.signature !== 'string' || mapping.signature !== inspection.signature) return fail('formulaire_change');

  // 2. Every key is a field of the form, once; every source is one with a value.
  const byKey = new Map(fields.map((f) => [f.key, f]));
  if (byKey.size !== fields.length) return fail('illisible');
  const entries = new Map();
  for (const e of mapping.fields) {
    if (!byKey.has(e.key) || entries.has(e.key) || !Object.hasOwn(values, e.source)) return fail('illisible');
    entries.set(e.key, e);
  }

  // 3. A required box that commits the candidate beyond this application stops everything. Such a box is never ticked.
  const forbidden = fields.find((f) => f.role === 'engagement' && f.required);
  if (forbidden) return fail('case_interdite', forbidden.label);
  // A required letter field needs the letter in its own form: the file for a file field, the text for the others.
  for (const f of fields) {
    if (f.required && f.role === 'lettre' && !(f.type === 'file' ? values.lettre : values['lettre.texte'])) return fail('lettre', f.label);
  }
  const active = (f) => f.role !== 'engagement' && entries.has(f.key);

  // 4 and 5. The source fits the field.
  for (const f of fields) {
    if (!active(f)) continue;
    if (fitError(f, entries.get(f.key))) return fail('illisible');
  }
  // A consent source on a field that is not a consent box is refused even when that field is an engagement box.
  for (const e of mapping.fields) if (e.source === 'consentement' && byKey.get(e.key).role !== 'consentement' && byKey.get(e.key).role !== 'engagement') return fail('illisible');

  // 6. The option of a choice repeats its source.
  for (const f of fields) {
    if (!active(f)) continue;
    const e = entries.get(f.key);
    if (e.source === 'vide' || !isChoice(f)) continue;
    if (!repeats(f, e, values[e.source].value)) return fail('illisible');
  }

  // 7. A required letter needs a ready letter.
  const letterAvailable = Boolean(values.lettre || values['lettre.texte']);
  for (const f of fields) if (f.required && f.role === 'lettre' && !letterAvailable) return fail('lettre', f.label);

  // 8. A required field needs a source.
  for (const f of fields) {
    if (!f.required) continue;
    const e = entries.get(f.key);
    if (!e || e.source === 'vide') return fail('question', f.label);
  }

  const plan = fields.map((f) => {
    const step = { key: f.key, label: f.label, role: f.role, type: f.type };
    const e = active(f) ? entries.get(f.key) : null;
    if (!e || e.source === 'vide') return { ...step, action: 'skip', source: null };
    const v = values[e.source];
    if (f.type === 'file') return { ...step, action: 'upload', source: e.source, file: v.value };
    if (isSingleBox(f)) return { ...step, action: 'check', source: e.source };
    if (isChoice(f)) return { ...step, action: f.type === 'select' || f.type === 'combobox' ? 'select' : 'check', source: e.source, option: e.option };
    return { ...step, action: 'fill', source: e.source, value: v.value };
  });
  return { ok: true, plan };
}
