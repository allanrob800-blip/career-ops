// Teamtailor forms (dry run: candidate[...] names, « Requis » marks, form marker job-application-form).
// The confirmation signs are those of the test pages; the first real send confirms them, and a missing sign gives
// `incertain`, never a second click.
import { normLabel } from '../fields.mjs';

export const teamtailor = {
  name: 'Teamtailor',
  matches: (o) => o?.ats === 'Teamtailor' || /job-application-form/i.test(o?.form?.marker || ''),
  fieldKey: (field) => field.name || `q:${normLabel(field.label)}`,
  submitText: /envoyer ma candidature|submit application/i,
  confirmed({ url, text }) {
    let path = '';
    try { path = new URL(url).pathname; } catch { /* no path */ }
    return /(thank|merci|confirm)/i.test(path)
      || /merci pour (votre|ta) candidature|candidature a bien été (envoyée|reçue)|thank you for (your )?appl/i.test(text || '');
  },
};
