import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSearchPreferences, buildSearchQuery, parseSearchBudget, parseSearchLength, searchPreferenceLabel, searchOptions } from './search-preferences.ts';
import { discoverShades, discoverBudgets } from './discover-options.ts';
import { cleanQuery, MAX_SEARCH_QUERY_LENGTH } from '../../../../packages/core/index.ts';

test('canonical season and cut preferences translate with the submitted language', () => {
  const selected = { ...blankSearchPreferences, fabric: 'Linen', color: 'Sage', occasion: 'University', season: 'Summer', cut: 'Bisht', closure: 'Open front', budget: '٣٠٠' };
  assert.equal(buildSearchQuery('عباية', selected, 'ar'), 'عباية كتان أخضر رمادي للجامعة صيفية بشت مفتوحة حتى 300 ريال');
  assert.equal(buildSearchQuery('abaya', selected, 'en'), 'abaya Linen Sage University Summer Bisht Open front up to 300 SAR');
  assert.equal(searchPreferenceLabel('cut', 'فراشة', 'en'), 'Butterfly');
  assert.equal(searchPreferenceLabel('season', 'guaranteed cool', 'en'), '');
});

test('long search drafts never silently remove selected preference terms or the budget', () => {
  const selected = { ...blankSearchPreferences, fabric: 'Velvet', color: 'Burgundy', occasion: 'Occasion', season: 'Winter', cut: 'Flared', closure: 'Closed front', budget: '۴۰۰' };
  for (const language of ['ar', 'en'] as const) {
    const result = buildSearchQuery('ｌｏｎｇ\u0000 search  '.repeat(30), selected, language);
    assert.ok(result.length <= MAX_SEARCH_QUERY_LENGTH);
    assert.equal(cleanQuery(result), result, 'The displayed phrase is exactly what the API client transmits.');
    assert.ok(result.includes(searchPreferenceLabel('season', selected.season, language)));
    assert.ok(result.includes(searchPreferenceLabel('cut', selected.cut, language)));
    assert.ok(result.includes(searchPreferenceLabel('closure', selected.closure, language)));
    assert.ok(result.endsWith(language === 'ar' ? 'حتى 400 ريال' : 'up to 400 SAR'));
  }
  assert.equal(buildSearchQuery(' abaya ', blankSearchPreferences, 'en'), 'abaya');
  assert.equal(blankSearchPreferences.season, '');
});

test('bilingual refinement boundaries preserve complete emoji and all selected terms', () => {
  const selected = { ...blankSearchPreferences, fabric: 'Linen', season: 'Summer', closure: 'Open front', budget: '٣٠٠' };
  for (const language of ['ar', 'en'] as const) {
    const refinements = buildSearchQuery('', selected, language);
    const available = MAX_SEARCH_QUERY_LENGTH - refinements.length - 1;
    const exactBase = 'ع'.repeat(available - 2) + '🧕';
    const exact = buildSearchQuery(exactBase, selected, language);
    assert.equal(exact, `${exactBase} ${refinements}`);
    assert.equal(exact.length, MAX_SEARCH_QUERY_LENGTH);
    const crossing = buildSearchQuery('ع'.repeat(available - 1) + '🧕', selected, language);
    assert.equal(crossing, `${'ع'.repeat(available - 1)} ${refinements}`);
    for (const result of [exact, crossing]) {
      assert.ok(result.length <= MAX_SEARCH_QUERY_LENGTH);
      assert.equal(cleanQuery(result), result);
      assert.doesNotThrow(() => encodeURIComponent(result));
      assert.equal(decodeURIComponent(encodeURIComponent(result)), result);
    }
  }
});

test('unrefined and malformed search drafts remain encodable in both languages', () => {
  for (const language of ['ar', 'en'] as const) {
    const result = buildSearchQuery('ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 1) + '🧕', blankSearchPreferences, language);
    assert.equal(result, 'ع'.repeat(MAX_SEARCH_QUERY_LENGTH - 1));
    assert.doesNotThrow(() => encodeURIComponent(result));
    assert.equal(buildSearchQuery(' abaya \ud83e \uddd5 linen 🧕 ', blankSearchPreferences, language), 'abaya linen 🧕');
  }
});

test('whole-riyal budgets accept complete Arabic, Persian and ASCII integers without changing their amount', () => {
  for (const [input, expected] of [['', ''], ['  ', ''], ['1', '1'], ['99999', '99999'], ['٣٠٠', '300'], ['۴۰۰', '400'], ['  00150  ', '150']]) {
    assert.equal(parseSearchBudget(input), expected);
  }
});

test('decimal, range, signed and overlong budgets cannot become plausible but wrong amounts', () => {
  for (const value of ['1000+', '150.50', '١٥٠٫٥٠', '150–250', '150-250', '100000', '9999999999', '0', '٠', '-150', '+150', '1e3', 'SAR 150', '1,500', '١٬٥٠٠', '15 00', '150\u0000']) {
    assert.equal(parseSearchBudget(value), null, value);
    for (const language of ['ar', 'en'] as const) {
      assert.throws(() => buildSearchQuery('abaya', { ...blankSearchPreferences, budget: value }, language), RangeError, value);
    }
  }
  for (const value of [null, undefined, 150, {}, []]) assert.equal(parseSearchBudget(value), null);
});

test('valid budget boundary and leading zeros preserve the displayed and transmitted complete amount', () => {
  assert.equal(buildSearchQuery('abaya', { ...blankSearchPreferences, budget: '٩٩٩٩٩' }, 'en'), 'abaya up to 99999 SAR');
  assert.equal(buildSearchQuery('عباية', { ...blankSearchPreferences, budget: '00150' }, 'ar'), 'عباية حتى 150 ريال');
  assert.equal(buildSearchQuery('abaya', { ...blankSearchPreferences, budget: ' ' }, 'en'), 'abaya');
});

test('a blank garment length leaves a budget-only query unchanged', () => {
  const budgetOnly = { ...blankSearchPreferences, budget: '400' };
  assert.equal(blankSearchPreferences.lengthCm, '');
  assert.equal(parseSearchLength(''), '');
  assert.equal(parseSearchLength('   '), '');
  assert.equal(buildSearchQuery('abaya', budgetOnly, 'en'), buildSearchQuery('abaya', { ...budgetOnly, lengthCm: '' }, 'en'));
  assert.equal(buildSearchQuery('abaya', budgetOnly, 'en'), 'abaya up to 400 SAR');
  assert.equal(buildSearchQuery('عباية', budgetOnly, 'ar'), 'عباية حتى 400 ريال');
});

test('garment length stays in centimetres from 30 to 220 and keeps its unit in both languages', () => {
  assert.equal(parseSearchLength('142.24'), '142.24');
  assert.equal(parseSearchLength('١٤٢٫٢٤'), '142.24');
  assert.equal(parseSearchLength(' 142.20 '), '142.2');
  assert.equal(parseSearchLength('30'), '30');
  assert.equal(parseSearchLength('30.00'), '30');
  assert.equal(parseSearchLength('100'), '100');
  assert.equal(parseSearchLength('180'), '180');
  assert.equal(parseSearchLength('220'), '220');
  assert.equal(parseSearchLength('220.00'), '220');
  const selected = { ...blankSearchPreferences, fabric: 'Linen', budget: '300', lengthCm: '142.24' };
  const english = buildSearchQuery('abaya', selected, 'en');
  const arabic = buildSearchQuery('عباية', selected, 'ar');
  assert.equal(english, 'abaya Linen up to 300 SAR length 142.24 cm');
  assert.equal(arabic, 'عباية كتان حتى 300 ريال طول 142.24 سم');
  assert.ok(english.length <= MAX_SEARCH_QUERY_LENGTH);
  assert.ok(arabic.length <= MAX_SEARCH_QUERY_LENGTH);
  assert.equal(english.includes('″'), false);
  assert.equal(arabic.includes('بوصة'), false);
});

test('malformed garment lengths cannot become a nearby centimetre value', () => {
  for (const value of [
    '29.99', '220.01', '29', '221', '100cm', '142.24 cm', '56 in', '56″',
    '142.242', '142.244', '1e2', '+142', '-30', '30-40', '30–40', '1,42.24',
    '142.2.4', '142..24', '30\u0000', '30\n', '١٢٣٤٥٦٧',
  ]) {
    assert.equal(parseSearchLength(value), null, value);
    for (const language of ['ar', 'en'] as const) {
      assert.throws(
        () => buildSearchQuery('abaya', { ...blankSearchPreferences, budget: '300', lengthCm: value }, language),
        RangeError,
        value,
      );
    }
  }
  for (const value of [null, undefined, 142.24, {}, []]) assert.equal(parseSearchLength(value), null);
});


test('a long bilingual base reserves every category, budget and centimetre term without splitting UTF-16', () => {
  const selected = {
    ...blankSearchPreferences,
    fabric: 'Linen', color: 'Burgundy', occasion: 'University', season: 'Summer',
    cut: 'Butterfly', closure: 'Open front', budget: '٩٩٩٩٩', lengthCm: '١٤٢٫٢٤',
  };
  for (const language of ['ar', 'en'] as const) {
    const refinements = buildSearchQuery('', selected, language);
    const available = MAX_SEARCH_QUERY_LENGTH - refinements.length - 1;
    const exactBase = 'ع'.repeat(available - 2) + '🧕';
    const exact = buildSearchQuery(exactBase, selected, language);
    const crossing = buildSearchQuery('ع'.repeat(available - 1) + '🧕', selected, language);
    assert.equal(exact, `${exactBase} ${refinements}`);
    assert.equal(exact.length, MAX_SEARCH_QUERY_LENGTH);
    assert.equal(crossing, `${'ع'.repeat(available - 1)} ${refinements}`);
    for (const query of [exact, crossing]) {
      assert.ok(query.length <= MAX_SEARCH_QUERY_LENGTH);
      for (const key of ['fabric', 'color', 'occasion', 'season', 'cut', 'closure'] as const) {
        assert.ok(query.includes(searchPreferenceLabel(key, selected[key], language)), key);
      }
      assert.ok(query.includes(language === 'ar' ? 'حتى 99999 ريال' : 'up to 99999 SAR'));
      assert.ok(query.endsWith(language === 'ar' ? 'طول 142.24 سم' : 'length 142.24 cm'));
      assert.equal(cleanQuery(query), query);
      assert.equal(decodeURIComponent(encodeURIComponent(query)), query);
    }
  }
});


test('primary choices use clear colour names and distinct white, olive and patterned searches', () => {
  assert.deepEqual(discoverShades.map(shade => shade.en), ['Black', 'Brown', 'Navy', 'Burgundy', 'White', 'Pink', 'Olive', 'Beige', 'Patterned']);
  assert.deepEqual(searchOptions.color.slice(0, 9), discoverShades.map(({ ar, en }) => [ar, en]));
  for (const shade of discoverShades) {
    assert.equal(searchPreferenceLabel('color', shade.en, 'ar'), shade.ar);
    assert.equal(searchPreferenceLabel('color', shade.ar, 'en'), shade.en);
  }
  const white = discoverShades.find(shade => shade.en === 'White')!;
  const olive = discoverShades.find(shade => shade.en === 'Olive')!;
  const patterned = discoverShades.find(shade => shade.en === 'Patterned')!;
  assert.equal(white.queryAr, 'عباية بيضاء');
  assert.equal(white.queryEn, 'white abaya');
  assert.equal(olive.queryAr, 'عباية زيتي');
  assert.equal(olive.queryEn, 'olive abaya');
  assert.equal(patterned.queryAr, 'عبايات منقوشة');
  assert.equal(patterned.queryEn, 'patterned abayas');
  assert.equal(buildSearchQuery('عبايات', { ...blankSearchPreferences, color: 'Patterned' }, 'ar'), 'عبايات منقوشة');
});

test('legacy Lilac stays light purple and Sage stays sage while old free-text queries are preserved', () => {
  for (const value of ['Lilac', 'ليلكي', 'ليلاك', 'بنفسجي فاتح']) {
    assert.equal(searchPreferenceLabel('color', value, 'ar'), 'بنفسجي فاتح');
    assert.equal(searchPreferenceLabel('color', value, 'en'), 'Lilac');
    assert.equal(buildSearchQuery('عباية', { ...blankSearchPreferences, color: value }, 'ar'), 'عباية بنفسجي فاتح');
    assert.equal(buildSearchQuery('abaya', { ...blankSearchPreferences, color: value }, 'en'), 'abaya Lilac');
  }
  for (const value of ['Sage', 'أخضر رمادي', 'أخضر مريمي', 'ساج']) {
    assert.equal(searchPreferenceLabel('color', value, 'ar'), 'أخضر رمادي');
    assert.equal(searchPreferenceLabel('color', value, 'en'), 'Sage');
    assert.equal(buildSearchQuery('abaya', { ...blankSearchPreferences, color: value }, 'en'), 'abaya Sage');
  }
  assert.equal(searchPreferenceLabel('color', 'Blush', 'en'), 'Blush');
  assert.equal(searchPreferenceLabel('color', 'Blue', 'ar'), 'أزرق');
  assert.equal(searchPreferenceLabel('color', 'Grey', 'ar'), 'رمادي');
  for (const query of ['lilac abaya', 'عباية ليلكي', 'sage green abaya', 'عباية أخضر مريمي']) {
    for (const language of ['ar', 'en'] as const) assert.equal(buildSearchQuery(query, blankSearchPreferences, language), query);
  }
});

test('higher home budgets are explicit maxima and All prices removes the maximum', () => {
  assert.deepEqual(discoverBudgets, ['250', '500', '1000', '2000', '3000', '']);
  for (const budget of discoverBudgets) {
    assert.equal(parseSearchBudget(budget), budget);
    const preferences = { ...blankSearchPreferences, budget };
    assert.equal(buildSearchQuery('عباية', preferences, 'ar'), budget ? `عباية حتى ${budget} ريال` : 'عباية');
    assert.equal(buildSearchQuery('abaya', preferences, 'en'), budget ? `abaya up to ${budget} SAR` : 'abaya');
  }
});


test('Search retains all five supplemental colours with clear labels and distinct canonical queries', () => {
  const supplemental = [
    ['بنفسجي فاتح', 'Lilac'], ['أخضر رمادي', 'Sage'], ['وردي فاتح', 'Blush'],
    ['أزرق', 'Blue'], ['رمادي', 'Grey'],
  ];
  assert.deepEqual(searchOptions.color.slice(9), supplemental);
  for (const [ar, en] of supplemental) {
    assert.equal(searchPreferenceLabel('color', en, 'ar'), ar);
    assert.equal(searchPreferenceLabel('color', ar, 'en'), en);
    assert.equal(buildSearchQuery('عباية', { ...blankSearchPreferences, color: en }, 'ar'), `عباية ${ar}`);
    assert.equal(buildSearchQuery('abaya', { ...blankSearchPreferences, color: en }, 'en'), `abaya ${en}`);
  }
  assert.equal(searchPreferenceLabel('color', 'وردي', 'en'), 'Pink', 'An ambiguous raw Arabic label is not silently changed to Blush.');
  assert.equal(searchPreferenceLabel('color', 'Blush', 'ar'), 'وردي فاتح');
  for (const query of ['عباية وردي', 'عباية وردي فاتح', 'عباية أخضر مريمي', 'sage green abaya']) {
    assert.equal(buildSearchQuery(query, blankSearchPreferences, 'ar'), query);
    assert.equal(buildSearchQuery(query, blankSearchPreferences, 'en'), query);
  }
});
