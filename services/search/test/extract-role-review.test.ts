import test from 'node:test';
import assert from 'node:assert/strict';
import {extractProducts} from '../src/extract.ts';

const source = 'https://merchant.sa/abaya';
const when = '2026-11-17T09:00:00Z';
const product = (extra: Record<string, unknown> = {}) => ({'@type':'Product', name:'Black abaya',
  sku:'SHOP-51', image:'/photo.jpg', offers:{'@type':'Offer',price:'250.50',priceCurrency:'SAR'}, ...extra});
const extract = (graph: unknown[], context: unknown = {'@vocab':'https://schema.org/'}) => {
  const html = `<script type="application/ld+json">${JSON.stringify({'@context':context,'@graph':graph})}</script>`;
  const result = extractProducts(html, source, when).products[0];
  assert.ok(result);
  return result;
};
const compactContexts: unknown[] = [
  {s:'https://schema.org/','@vocab':'s:'},
  {'@vocab':'s:',s:'https://schema.org/'},
  {s:{'@id':'https://schema.org/','@prefix':true},'@vocab':'s:'},
  {s:'https://schema.org#','@vocab':'s:'},
  [{s:'https://schema.org/'},{'@vocab':'s:'}],
];
for (const [index, context] of compactContexts.entries()) {
  test(`a declared compact Schema vocabulary cannot turn a Person into a brand: ${index}`, () => {
    const result = extract([product({brand:{'@context':context,'@type':'Person',name:'Wrong person'}})]);
    assert.equal(result.brand, undefined);
    assert.equal(result.offers[0].identity.brand, undefined);
    assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
    assert.equal(result.offers[0].price.amountHalalas, 25050);
  });
}
test('an inherited declared Schema prefix governs a compact nested vocabulary', () => {
  const result = extract([product({brand:{'@context':{'@vocab':'s:'},'@type':'Person',name:'Wrong person'}})], {s:'https://schema.org/'});
  assert.equal(result.brand, undefined);
  assert.equal(result.offers[0].identity.brand, undefined);
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
  assert.equal(result.offers[0].price.amountHalalas, 25050);
});

const foreignControls: Array<[string, unknown]> = [
  ['foreign absolute vocabulary',{'@vocab':'https://foreign.example/vocab/'}],
  ['null vocabulary',{'@vocab':null}],
  ['foreign declared prefix',{s:'https://foreign.example/','@vocab':'s:'}],
  ['undeclared prefix',{'@vocab':'unknown:'}],
  ['explicit nonprefix mapping',{s:{'@id':'https://schema.org/','@prefix':false},'@vocab':'s:'}],
  ['foreign direct term override',{'@vocab':'https://schema.org/',Person:'https://foreign.example/Person'}],
];
for (const [label, context] of foreignControls) test(`${label} is not promoted to a known Schema Person role`, () => {
  const result = extract([product({brand:{'@context':context,'@type':'Person',name:'Declared label'}})]);
  assert.equal(result.brand, 'Declared label');
  assert.equal(result.offers[0].identity.brand, 'Declared label');
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
  assert.equal(result.offers[0].price.amountHalalas, 25050);
});
test('absolute Schema vocabulary still blocks known Person brand evidence', () => {
  const result = extract([product({brand:{'@context':{'@vocab':'https://schema.org/'},'@type':'Person',name:'Wrong'}})]);
  assert.equal(result.brand, undefined); assert.equal(result.offers[0].identity.brand, undefined);
});
test('absolute Schema type stays known under a foreign vocabulary', () => {
  const result = extract([product({brand:{'@context':{'@vocab':'https://foreign.example/'},'@type':'https://schema.org/Person',name:'Wrong'}})]);
  assert.equal(result.brand, undefined); assert.equal(result.offers[0].identity.brand, undefined);
});

for (const type of ['Person','Offer','WebPage']) test(`known ${type} identity cannot become a photo through a coerced string reference`, () => {
  for (const image of ['/person','https://merchant.sa/person','/person?utm_source=campaign']) {
    for (const reversed of [false,true]) {
      const graph = [product({image}), {'@type':type,'@id':'https://merchant.sa/person',name:'Unrelated entity',contentUrl:'/wrong.jpg'}];
      if (reversed) graph.reverse();
      const result = extract(graph, {'@vocab':'https://schema.org/',image:{'@id':'https://schema.org/image','@type':'@id'}});
      assert.equal(result.imageUrl, undefined, `${image}; reversed=${reversed}`);
      assert.equal(result.offers[0].price.amountHalalas, 25050);
    }
  }
});
test('ordinary declared photo URLs without contradictory roles remain accepted', () => {
  for (const image of ['/photo.jpg','https://merchant.sa/photo.jpg']) {
    const result = extract([product({image})]);
    assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
    assert.equal(result.offers[0].price.amountHalalas, 25050);
  }
});
test('compact Schema vocabulary also blocks Person photo evidence', () => {
  for (const context of compactContexts) {
    const result = extract([product({image:{'@context':context,'@type':'Person',contentUrl:'/wrong.jpg'}})]);
    assert.equal(result.imageUrl, undefined); assert.equal(result.offers[0].price.amountHalalas, 25050);
  }
});
test('a compact vocabulary keeps its namespace after a later prefix shadow', () => {
  const image = {'@context':[{s:'https://schema.org/','@vocab':'s:'},{s:'https://foreign.example/'}],'@type':'Person',contentUrl:'/wrong.jpg'};
  assert.equal(extract([product({image})]).imageUrl, undefined);
});
test('canonical role comparison retains distinct meaningful URL variants', () => {
  const result = extract([product({image:'/photo.jpg?variant=black'}), {'@id':'/photo.jpg?variant=white','@type':'Person',name:'Another identity'}]);
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg?variant=black');
  assert.equal(result.offers[0].price.amountHalalas, 25050);
});
test('a foreign-vocabulary namesake is not treated as a known Schema image role', () => {
  const result = extract([product({image:'/photo.jpg'}), {'@context':{'@vocab':'https://foreign.example/'},'@id':'/photo.jpg','@type':'Person',name:'Foreign declaration'}]);
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg');
});
test('ordinary ImageObject IDs remain accepted through a declared string URL', () => {
  const result = extract([product({image:'/photo.jpg'}), {'@id':'/photo.jpg','@type':'ImageObject',contentUrl:'/photo.jpg'}]);
  assert.equal(result.imageUrl, 'https://merchant.sa/photo.jpg'); assert.equal(result.offers[0].price.amountHalalas, 25050);
});
