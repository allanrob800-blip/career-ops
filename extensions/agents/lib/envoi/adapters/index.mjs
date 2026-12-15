// The form adapters, in the order they are tried: Teamtailor, Flatchr, then the generic one when it reads the form.
// Adapter = {name, matches(o), fieldKey(field, index), submitText: RegExp, confirmed({url, text}) -> boolean}
// `o` = {ats, form} (form: the raw form of page-read.mjs).
import { teamtailor } from './teamtailor.mjs';
import { flatchr } from './flatchr.mjs';
import { generic } from './generic.mjs';

export const ADAPTERS = [teamtailor, flatchr, generic];

/** The adapter for the form, or null (no form, or a structure no adapter reads with certainty). */
export function pickAdapter(o) {
  if (!o?.form) return null;
  return ADAPTERS.find((a) => a.matches(o)) || null;
}

export const adapterByName = (name) => ADAPTERS.find((a) => a.name === name) || null;
