import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cleanText, extractProducts} from '../src/extract.ts';
import {pageOptsOut} from '../src/inspect.ts';

const product = {'@type': 'Product', name: 'عباية', sku: 'SAFE-1', offers: {price: '120', priceCurrency: 'SAR'}};
const script = '<script type="application/ld+json">' + JSON.stringify(product) + '</script>';

test('uppercase and lowercase hexadecimal entities preserve Arabic product and result titles', () => {
  const upper = '&#X0639;&#X0628;&#X0627;&#X064A;&#X0629;';
  const lower = upper.replaceAll('X', 'x');
  assert.equal(cleanText(upper), 'عباية');
  assert.equal(cleanText(lower), 'عباية');
  assert.equal(cleanText('&#1593;&#1576;&#1575;&#1610;&#1577;'), 'عباية');
  assert.equal(cleanText('&lt;b&gt;' + upper + '&lt;/b&gt;'), 'عباية');
  assert.equal(cleanText('&#x110000; A &#X0;'), 'A');
  const input = '<script type="application/ld+json">' + JSON.stringify({...product, name: upper}) + '</script>';
  assert.equal(extractProducts(input, 'https://shop.sa/p').products[0].title.ar, 'عباية');
});

test('structured extraction respects tag boundaries, quoted attributes, comments and raw text', () => {
  assert.equal(extractProducts(script.replace('type=', 'data-title="a > b" TYPE=').replace('</script>', '</SCRIPT >'), 'https://shop.sa/p').products.length, 1);
  assert.equal(extractProducts(script.replace('application/ld+json', 'APPLICATION/LD+JSON'), 'https://shop.sa/p').products.length, 1);
  assert.equal(extractProducts('<!-- ' + script + ' -->', 'https://shop.sa/p').products.length, 0);
  for (const tag of ['style', 'textarea', 'title']) {
    assert.equal(extractProducts('<' + tag + '>' + script + '</' + tag + '>', 'https://shop.sa/p').products.length, 0, tag);
  }
  const fakeAttribute = '<div data-html=\'' + script.replaceAll("'", '') + '\'>text</div>';
  assert.equal(extractProducts(fakeAttribute, 'https://shop.sa/p').products.length, 0);
  assert.equal(extractProducts('<script type=text/plain>fake ' + script + '</script>', 'https://shop.sa/p').products.length, 0);
  assert.equal(extractProducts('<scripted type="application/ld+json">' + JSON.stringify(product) + '</scripted>', 'https://shop.sa/p').products.length, 0);
  assert.equal(extractProducts(script.replace('type=', 'type=text/plain type='), 'https://shop.sa/p').products.length, 0, 'first duplicate attribute follows HTML semantics');
  assert.equal(extractProducts('<!-- fake -->' + script, 'https://shop.sa/p').products.length, 1);
});

test('robots metadata is text-only and survives malformed prefixes without accepting forged tags', () => {
  const blocked = '<meta name=robots content=noindex>';
  assert.equal(pageOptsOut('<META data-note="x > y" NAME=robots CONTENT="no&#X69;ndex">'), true);
  assert.equal(pageOptsOut('<meta name=robots name=viewport content=noindex>'), true);
  assert.equal(pageOptsOut('<meta '.repeat(1000) + blocked), true);
  for (const html of [
    '<!-- ' + blocked + ' -->',
    '<script>const text = "' + blocked + '";</script>',
    '<style>/* ' + blocked + ' */</style>',
    '<textarea>' + blocked + '</textarea>',
    '<div data-note=\'' + blocked + '\'>text</div>',
  ]) assert.equal(pageOptsOut(html), false, html);
  assert.equal(pageOptsOut('<style>/* ' + blocked + ' */</style>' + blocked), true);
});

test('maximum-sized malformed input completes in a bounded child process and leaves healthy parsing usable', () => {
  // A child-process deadline can stop a synchronous regression; an in-process timer cannot.
  const extraction = new URL('../src/extract.ts', import.meta.url).href;
  const inspection = new URL('../src/inspect.ts', import.meta.url).href;
  const source = [
    'import assert from "node:assert/strict";',
    'const {cleanText,extractProducts}=await import(' + JSON.stringify(extraction) + ');',
    'const {pageOptsOut,MAX_PRODUCT_HTML_BYTES}=await import(' + JSON.stringify(inspection) + ');',
    'assert.equal(cleanText("<".repeat(2_000_000),240).length,240);',
    'const opening="<script type=\\"application/ld+json\\">";',
    'assert.equal(extractProducts(opening.repeat(Math.floor(MAX_PRODUCT_HTML_BYTES/opening.length)),"https://shop.sa/p").products.length,0);',
    'assert.equal(pageOptsOut("<meta ".repeat(Math.floor(MAX_PRODUCT_HTML_BYTES/6))),false);',
    'assert.equal(pageOptsOut("<meta ".repeat(Math.floor(MAX_PRODUCT_HTML_BYTES/6)-10)+"<meta name=robots content=noindex>"),true);',
    'assert.equal(extractProducts(' + JSON.stringify(script) + ',"https://shop.sa/p").products.length,1);',
    'console.log("bounded parsing and recovery passed");',
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {encoding: 'utf8', timeout: 15_000, maxBuffer: 200_000});
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /bounded parsing and recovery passed/);
});
