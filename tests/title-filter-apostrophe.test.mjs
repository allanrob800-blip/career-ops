import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTitleFilter, foldTitle } from '../title-keywords.mjs';

// French boards often write the typographic apostrophe (U+2019); a title_filter
// typed with a straight apostrophe used to miss "Ingénieur d’affaires".
test('typographic and straight apostrophes match each other', () => {
  const f = buildTitleFilter({ positive: ["Ingénieur d'affaires", 'Chargé d’affaires'], negative: [] });
  assert.equal(f('Ingénieur d’affaires H/F'), true);
  assert.equal(f("Ingénieur d'affaires H/F"), true);
  assert.equal(f("Chargée d'affaires"), false);
  assert.equal(f("Chargé d'affaires CVC"), true);
  assert.equal(f('Chargé d’affaires CVC'), true);
});

test('negative keywords fold apostrophes too', () => {
  const f = buildTitleFilter({ positive: ['commercial'], negative: ["chef d'équipe"] });
  assert.equal(f('Commercial et chef d’équipe'), false);
});

test('foldTitle folds U+2019 and U+02BC', () => {
  assert.equal(foldTitle('D’affaires'), "d'affaires");
  assert.equal(foldTitle('Dʼaffaires'), "d'affaires");
});
