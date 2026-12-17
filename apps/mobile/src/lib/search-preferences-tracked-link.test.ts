import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSearchPreferences, buildSearchQuery } from './search-preferences.ts';
import { cleanQuery } from '../../../../packages/core/index.ts';

const product = 'https://www.aya.app/products/mwt5284';
test('whole accepted product links drop tracking model-like text before search refinements', () => {
  for (const language of ['ar', 'en'] as const) {
    for (const suffix of ['?utm_campaign=BF2026', '?utm_source=instagram&utm_campaign=AB1234', '?gclid=AB1234', '#BF2026']) {
      assert.equal(buildSearchQuery(product + suffix, blankSearchPreferences, language), product);
      const preferences = { ...blankSearchPreferences, color: 'Brown', fabric: 'Velvet', budget: '٣٠٠', lengthCm: '١٤٠٫٥' };
      assert.equal(buildSearchQuery(product + suffix, preferences, language), buildSearchQuery(product, preferences, language));
    }
  }
});
test('genuine variant and other query selectors remain byte-for-byte in the cleaned input', () => {
  for (const suffix of ['?variant=67896256528604', '?variant=67896256528604&utm_campaign=BF2026', '?color=Brown&utm_campaign=BF2026', '?foo=AB1234']) {
    assert.equal(buildSearchQuery(product + suffix, blankSearchPreferences, 'en'), product + suffix);
  }
});
test('mixed text, quoted URLs, other merchants and invalid product URLs retain normal query semantics', () => {
  for (const input of ['Aya MWT5284 AB1234', 'black linen abaya', 'عباية سوداء كتان',
    'Aya ' + product + '?utm_campaign=BF2026', product + '?utm_campaign=BF2026 black abaya',
    '"' + product + '?utm_campaign=BF2026"', 'https://other.example.org/products/mwt5284?utm_campaign=BF2026',
    'https://www.aya.app.evil.example/products/mwt5284?utm_campaign=BF2026',
    'https://www.aya.app/collections/mwt5284?utm_campaign=BF2026',
    'https://www.aya.app/products/../products/mwt5284?utm_campaign=BF2026',
    'https://www.aya.app/products/mwt5284/?utm_campaign=BF2026']) {
    assert.equal(buildSearchQuery(input, blankSearchPreferences, 'en'), cleanQuery(input), input);
  }
});
test('full long campaign URLs are validated before the search length limit', () => {
  const tracked = product + '?utm_campaign=BF2026&utm_content=' + 'x'.repeat(240);
  for (const language of ['ar', 'en'] as const) {
    const preferences = { ...blankSearchPreferences, color: 'Brown', budget: '٣٠٠' };
    assert.equal(buildSearchQuery(tracked, preferences, language), buildSearchQuery(product, preferences, language));
  }
});
test('late real selectors and mixed text cannot disappear before URL acceptance', () => {
  const long = product + '?utm_campaign=BF2026&utm_content=' + 'x'.repeat(240);
  for (const suffix of ['&variant=67896256528604', '&color=Brown', '&foo=AB1234',
    ' black abaya', '\tآيا MWT9999', '\u0000&variant=67896256528604', '\u202e&variant=67896256528604']) {
    const input = long + suffix;
    for (const language of ['ar', 'en'] as const) {
      assert.equal(buildSearchQuery(input, blankSearchPreferences, language), cleanQuery(input), suffix);
    }
  }
});
