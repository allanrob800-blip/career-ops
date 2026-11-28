// Company names as file names, for the shared memory (extensions/agents/README.md › « Mémoire partagée »):
// data/entreprises/{slug}.md, and the links the journal makes to it.

/** Lower-case ASCII words joined by hyphens, accents dropped, at most 60 characters; null when nothing is left. */
export function companySlug(name) {
  if (typeof name !== 'string') return null;
  const slug = name.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return slug || null;
}

/** Text folded for search: lower case, accents dropped, whitespace runs as one space. */
export function fold(text) {
  return String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ');
}
