// Ordinary HTML forms, only when they read without doubt: a real <form>, one submit button, and a label (or an
// e-mail / phone type) on every required field. Anything else is not simple.
import { normLabel, fieldLabel } from '../fields.mjs';

// The submit wording of the dry run (envoi-inspect.mjs › readFrame).
export const SUBMIT_TEXT = /envoyer|soumettre|submit|postuler|valider|candidater|send|apply|je postule|terminer/i;

/** True when the generic adapter reads `form` (raw, from page-read.mjs) with certainty. */
export function readable(form) {
  if (!form || form.isForm !== true || form.submitCount !== 1 || !form.submit) return false;
  return (form.fields || []).every((f) => !f.required || fieldLabel(f) || f.type === 'email' || f.type === 'tel');
}

export const generic = {
  name: 'générique',
  matches: (o) => readable(o?.form),
  fieldKey: (field, index) => field.name || `q:${normLabel(field.label)}#${index + 1}`,
  submitText: SUBMIT_TEXT,
  confirmed({ url, text }) {
    let path = '';
    try { path = new URL(url).pathname; } catch { /* no path */ }
    return /(merci|thank|confirm|success)/i.test(path)
      || /candidature a bien été|merci pour votre candidature|votre candidature (a été )?(envoyée|transmise|reçue)|thank you for (your )?appl/i.test(text || '');
  },
};
