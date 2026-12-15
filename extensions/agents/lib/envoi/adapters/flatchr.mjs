// Flatchr forms (dry run: rendered by script in a window after « Postuler »; the phone and the file fields have no
// name). Confirmation by the text only; unverified until the first real send (a missing sign gives `incertain`).
import { normLabel } from '../fields.mjs';

export const flatchr = {
  name: 'Flatchr',
  matches: (o) => o?.ats === 'Flatchr',
  fieldKey: (field) => field.name || `q:${normLabel(field.label)}`,
  submitText: /^(postuler|apply|envoyer)$/i,
  confirmed: ({ text }) => /candidature a bien été (envoyée|transmise|reçue)|merci pour votre candidature|application (has been )?(sent|received)/i.test(text || ''),
};
