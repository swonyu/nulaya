import test from 'node:test';
import assert from 'node:assert/strict';
import { publicHttps } from './public-url.mjs';

test('public destinations reject malformed DNS and authority confusion', () => {
  for (const value of [
    'https://abc..shop/', 'https://-bad.shop/', 'https://bad-.shop/', 'https://_host.shop/',
    `https://${'a'.repeat(64)}.shop/`, `https://${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(63)].join('.')}/`,
    'https://shop.localhost./', 'https://example.net./', 'https://child.example.org/',
    'https://service.onion/', 'https://shop.test/', 'https://127.0.0.1/', 'https://0x7f000001/',
    'https://[::1]/', 'https://user:pass@public.shop/', 'http://public.shop/',
    'https://public.shop:8443/', 'https://public.shop\\hidden', 'https://public.shop/\u202eprivacy',
  ]) assert.equal(publicHttps(value), null, value);
});

test('public destinations preserve valid labels, paths and queries after canonicalization', () => {
  const url = publicHttps('https://3SHOP.fixture./privacy?lang=en&section=terms#contact');
  assert.equal(url?.href, 'https://3shop.fixture/privacy?lang=en&section=terms#contact');
  assert.equal(publicHttps('https://xn--mgbh0fb.fixture/policy')?.hostname, 'xn--mgbh0fb.fixture');
  assert.equal(publicHttps('https://a.b/privacy')?.pathname, '/privacy');
});
