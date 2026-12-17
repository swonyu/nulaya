import test from 'node:test';
import assert from 'node:assert/strict';
import { supportPageUrl } from './support-url.ts';

test('support links stay hidden unless the publisher supplies a public HTTPS origin', () => {
  for (const value of [undefined, '', 'not a URL', 'http://help.example.org', 'https://localhost',
    'https://127.0.0.1/', 'https://user@help.example.org/', 'https://help.example.org/path',
    'https://help.example.org/?q=x', 'https://help.example.org/#x']) {
    assert.equal(supportPageUrl(value, 'ar'), null);
  }
});

test('support links select the localized root before appending the privacy route', () => {
  assert.equal(supportPageUrl('https://help.example.org', 'ar'), 'https://help.example.org/');
  assert.equal(supportPageUrl('https://help.example.org/', 'en'), 'https://help.example.org/en/');
});
