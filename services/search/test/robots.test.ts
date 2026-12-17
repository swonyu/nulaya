import test from 'node:test';
import assert from 'node:assert/strict';
import { robotsAllows, RobotsPolicy } from '../src/robots.ts';
import { SafeHttpClient } from '../src/network.ts';

test('robots disallow, longest match and allow tie rules', () => {
  const rules = 'User-agent: *\nDisallow: /private\nAllow: /private/abaya\nDisallow: /tie\nAllow: /tie\n';
  assert.equal(robotsAllows(rules, '/private/account'), false);
  assert.equal(robotsAllows(rules, '/private/abaya/item'), true);
  assert.equal(robotsAllows(rules, '/tie'), true);
  assert.equal(robotsAllows(rules, '/public'), true);
});

test('specific agents override wildcard groups and equal specific groups combine', () => {
  const rules = 'User-agent: *\nDisallow: /\nUser-agent: DitharBot\nDisallow: /one\nUser-agent: DitharBot\nDisallow: /two';
  assert.equal(robotsAllows(rules, '/other'), true);
  assert.equal(robotsAllows(rules, '/one'), false);
  assert.equal(robotsAllows(rules, '/two'), false);
});

test('wildcards, terminal anchors, encoded unreserved and Arabic path matching', () => {
  assert.equal(robotsAllows('User-agent: *\nDisallow: /*?private=*', '/item?private=yes'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /end$', '/ending'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /%61baya', '/abaya'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /عباية', '/%D8%B9%D8%A8%D8%A7%D9%8A%D8%A9'), false);
});

test('missing robots permits page; auth/limit/server errors fail closed', async () => {
  for (const [status, allowed] of [[404, true], [410, true], [401, false], [403, false], [429, false], [500, false]] as const) {
    const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url) => ({status, body: '', headers: {}, url: url.href})});
    const policy = new RobotsPolicy(client);
    if (allowed) await policy.requireAllowed(new URL('https://shop.sa/p'));
    else await assert.rejects(policy.requireAllowed(new URL('https://shop.sa/p')), {code: 'robots-unavailable'});
  }
});

test('HTML anti-bot wall masquerading as robots is not permission', async () => {
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url) => ({status: 200, body: '<html>Verify</html>', headers: {'content-type': 'text/html'}, url: url.href})});
  await assert.rejects(new RobotsPolicy(client).requireAllowed(new URL('https://shop.sa/p')), {code: 'robots-unavailable'});
});

test('compressed robots response fails closed instead of parsing unreadable policy', async () => {
  const client = new SafeHttpClient({resolve: async () => [{address: '8.8.8.8', family: 4}], transport: async (url) => ({status: 200, body: 'compressed-bytes', headers: {'content-type': 'text/plain', 'content-encoding': 'gzip'}, url: url.href})});
  await assert.rejects(new RobotsPolicy(client).requireAllowed(new URL('https://shop.sa/p')), {code: 'robots-unavailable'});
});
