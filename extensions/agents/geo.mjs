#!/usr/bin/env node
// node extensions/agents/geo.mjs commune "<nom>" [--offline]  → JSON { coords, source } on stdout (exit 0 even if not found).
import { getCareerOpsRoot } from '../../path-resolver.mjs';
import { geocodeCommune } from './lib/geo.mjs';

const args = process.argv.slice(2);
const offline = args.includes('--offline');
const [cmd, name] = args.filter((a) => a !== '--offline');
if (cmd !== 'commune' || !name) {
  console.error('usage: node extensions/agents/geo.mjs commune "<nom>" [--offline]');
  process.exit(1);
}
console.log(JSON.stringify(await geocodeCommune(name, { root: getCareerOpsRoot(), offline })));
