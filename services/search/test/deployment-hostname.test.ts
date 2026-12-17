import test from 'node:test';
import assert from 'node:assert/strict';
import {validateHostname, validateContact, validateOrigins} from '../deploy/prepare-production.ts';

const reserved = ['localhost', 'example', 'local', 'localdomain', 'internal', 'invalid', 'test',
  'lan', 'home', 'onion', 'alt', 'arpa'];

test('production DNS validation rejects special-use suffixes and example domains at every public entry', () => {
  const names = [...reserved.map(suffix => 'service.' + suffix), 'router.home.arpa',
    ...['com', 'net', 'org'].flatMap(tld => ['example.' + tld, 'child.example.' + tld])];
  for (const name of names) {
    for (const spelling of [name, name.toUpperCase(), name + '.', name.toUpperCase() + '.']) {
      assert.throws(() => validateHostname(spelling), spelling);
      assert.throws(() => validateOrigins('https://' + spelling), spelling);
    }
    assert.throws(() => validateContact('owner@' + name), name);
  }
});

test('production DNS validation rejects malformed labels, IP literals and URL syntax', () => {
  for (const name of ['host.a-', '-host.com', 'host-.com', 'host..com', 'host.com..', '_host.com',
    'a'.repeat(64) + '.com', Array(4).fill('a'.repeat(63)).join('.'), '127.0.0.1', '[::1]', '::1',
    'https://shop.sa', 'shop.sa:443', 'shop.sa/path', 'shop.sa\n', 'shop.sa\0', 'shop.sa\\evil']) {
    assert.throws(() => validateHostname(name), name);
  }
});

test('production DNS validation canonicalizes one root dot without changing exact browser origins', () => {
  for (const [input, expected] of [['API.Shop.SA.', 'api.shop.sa'], ['3m.com', '3m.com'],
    ['shop-3.fixture.org', 'shop-3.fixture.org'], ['xn--mgbh0fb.xn--kgbechtv', 'xn--mgbh0fb.xn--kgbechtv']]) {
    assert.equal(validateHostname(input), expected);
  }
  assert.equal(validateOrigins('https://shop.sa.,https://shop.sa:8443,https://shop.sa.'),
    'https://shop.sa.,https://shop.sa:8443');
  assert.equal(validateOrigins('https://3m.com'), 'https://3m.com');
  for (const origin of ['https://SHOP.SA', 'https://shop.sa/', 'https://shop.sa:443',
    'https://shop.sa/path', 'https://shop.sa?x=1', 'https://user@shop.sa', 'http://shop.sa']) {
    assert.throws(() => validateOrigins(origin), origin);
  }
});
