import test from 'node:test';
import assert from 'node:assert/strict';
import {OriginRequestCooldown, retryAfterDeadline, retryAfterSeconds, MAX_PUBLIC_RETRY_AFTER_SECONDS} from '../src/provider-cooldown.ts';

const start = Date.UTC(2026, 10, 19, 10);

test('internal merchant waits retain long representable durations while public diagnostics keep their existing cap', () => {
  const long = MAX_PUBLIC_RETRY_AFTER_SECONDS + 600;
  assert.equal(retryAfterSeconds(String(long), start), Infinity);
  assert.equal(retryAfterDeadline(String(long), start), start + long * 1000);
  const date = new Date(start + long * 1000).toUTCString();
  assert.equal(retryAfterDeadline(date, start), start + long * 1000);
  assert.equal(retryAfterDeadline('9'.repeat(128), start), Infinity);
  assert.equal(retryAfterDeadline('0', start), start);
});

test('merchant deadline parsing retains strict HTTP-date forms and rejects malformed hints', () => {
  const until = Date.UTC(2026, 10, 19, 11);
  for (const date of ['Thu, 19 Nov 2026 11:00:00 GMT', 'Thursday, 19-Nov-26 11:00:00 GMT', 'Thu Nov 19 11:00:00 2026'])
    assert.equal(retryAfterDeadline(date, start), until);
  for (const value of [undefined, '', '-1', '1e3', 'Infinity', 'NaN', 'Fri, 19 Nov 2026 11:00:00 GMT', 'Thu, 32 Nov 2026 11:00:00 GMT'])
    assert.equal(retryAfterDeadline(value, start), undefined);
});

test('later short or ordinary responses cannot erase an active origin cooldown', () => {
  const cooldown = new OriginRequestCooldown(2);
  cooldown.observe('https://one.sa', 429, '600', start);
  cooldown.observe('https://one.sa', 503, '10', start + 1000);
  cooldown.observe('https://one.sa', 200, undefined, start + 2000);
  assert.equal(cooldown.waiting('https://one.sa', start + 599_999), true);
  assert.equal(cooldown.waiting('https://other.sa', start + 599_999), false);
  assert.equal(cooldown.waiting('https://one.sa', start + 600_000), false);
});

test('bounded origin storage never evicts a received wait to make room for another origin', () => {
  const cooldown = new OriginRequestCooldown(1);
  cooldown.observe('https://one.sa', 429, '600', start);
  cooldown.observe('https://two.sa', 503, '1200', start);
  assert.equal(cooldown.waiting('https://one.sa', start + 60_000), true);
  assert.equal(cooldown.waiting('https://two.sa', start + 600_001), true);
  assert.equal(cooldown.waiting('https://two.sa', start + 1_200_000), false);
  cooldown.observe('https://three.sa', 429, '60', start + 1_200_000);
  assert.equal(cooldown.waiting('https://three.sa', start + 1_259_999), true);
  assert.equal(cooldown.waiting('https://other.sa', start + 1_259_999), false);
});

test('missing or malformed transient hints use one minute; ordinary responses install no cooldown', () => {
  for (const status of [429, 503]) {
    const cooldown = new OriginRequestCooldown();
    cooldown.observe('https://one.sa', status, 'malformed', start);
    assert.equal(cooldown.waiting('https://one.sa', start + 59_999), true);
    assert.equal(cooldown.waiting('https://one.sa', start + 60_000), false);
  }
  for (const status of [200, 401, 403, 404, 500]) {
    const cooldown = new OriginRequestCooldown();
    cooldown.observe('https://one.sa', status, '600', start);
    assert.equal(cooldown.waiting('https://one.sa', start), false);
  }
});
