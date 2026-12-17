import test from 'node:test';
import assert from 'node:assert/strict';
import {createMerchantCatalogAdapter} from '../src/merchant-catalog.ts';
import {MerchantCatalogState} from '../src/merchant-catalog-state.ts';
import {catalogFixtureStorage} from './catalog-fixture-storage.ts';
const START = Date.parse('2026-11-18T05:00:00Z'), AHEAD = START + 180_000;
const FIRST = '00000000-0000-4000-8000-000000000001', NEXT = '00000000-0000-4000-8000-000000000002';
async function received(status: number, header: string | undefined, beginAt = AHEAD, responseAt = START) {
  const storage = catalogFixtureStorage(), gate = new MerchantCatalogState(storage.storage);
  let clock = beginAt, calls = 0;
  const adapter = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
    profileURL: 'https://nulaya-search.example.org/source/nulaya-catalog-profile.json', productURL: () => undefined,
    gate, now: () => clock, fetchImpl: async () => {calls++; clock = responseAt;
      return new Response(null, {status, headers: header === undefined ? {} : {'retry-after': header}});}});
  const outcome = await adapter.lookup({model: 'MWT5284'}); assert.equal(calls, 1);
  return {gate, state: (await gate.status()).state, outcome, adapter, calls: () => calls};
}

test('actual received numeric and HTTP-date waits survive a clock rewind between begin and headers', async () => {
  for (const status of [429, 503]) for (const header of ['120', new Date(START + 120_000).toUTCString()]) {
    const {gate, state, outcome, adapter, calls} = await received(status, header);
    assert.equal(state.pending, null); assert.equal(state.lastObservedAt, AHEAD);
    assert.equal(state.restriction?.until, AHEAD + 120_000);
    assert.equal(state.restriction?.advertised, true);
    if (status === 429) {
      assert.deepEqual(outcome, {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 300});
      assert.deepEqual(await adapter.lookup({model: 'MWT5284'}), outcome);
      assert.equal(calls(), 1);
    }
    assert.equal((await gate.begin(NEXT, START + 1)).allowed, false);
    assert.equal((await gate.begin(NEXT, AHEAD + 119_999)).allowed, false);
    assert.equal((await gate.begin(NEXT, AHEAD + 120_000)).allowed, true);
  }
});

test('missing and invalid429/503 headers retain the full local backoff across the same rewind', async () => {
  for (const status of [429, 503]) for (const header of [undefined, 'invalid']) {
    const {gate, state, outcome} = await received(status, header);
    assert.equal(state.restriction, null); assert.equal(state.backoff?.until, AHEAD + 60_000);
    assert.equal(state.backoff?.advertised, false); assert.equal('retryAfterSeconds' in outcome, false);
    assert.equal((await gate.begin(NEXT, START + 1)).allowed, false);
    assert.equal((await gate.begin(NEXT, AHEAD + 60_000)).allowed, true);
  }
});

test('ordinary forward-time positive waits retain their original exact deadline', async () => {
  for (const header of ['120', new Date(START + 120_000).toUTCString()]) {
    const {gate, state, outcome} = await received(429, header, START, START);
    assert.equal(state.restriction?.until, START + 120_000);
    assert.deepEqual(outcome, {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 120});
    assert.equal((await gate.begin(NEXT, START + 119_999)).allowed, false);
    assert.equal((await gate.begin(NEXT, START + 120_000)).allowed, true);
  }
});

test('zero and elapsed-date headers impose no artificial positive wait under either clock ordering', async () => {
  for (const beginAt of [START, AHEAD]) for (const header of ['0', new Date(START - 1000).toUTCString()]) {
    const {gate, outcome, state} = await received(429, header, beginAt, START);
    assert.deepEqual(outcome, {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 0});
    assert.equal(state.restriction?.until, START, 'Zero remaining wait retains its original received deadline.');
    assert.equal((await gate.begin(NEXT, START + 1)).allowed, true);
  }
});

test('long finite and unrepresentable advertised waits preserve their stronger private limits', async () => {
  const finite = await received(429, '31536001');
  assert.equal(finite.state.restriction?.until, AHEAD + 31_536_001_000);
  assert.equal('retryAfterSeconds' in finite.outcome, false);
  assert.equal((await finite.gate.begin(NEXT, AHEAD + 31_536_000_999)).allowed, false);
  const indefinite = await received(429, '9'.repeat(100));
  assert.equal(indefinite.state.restriction?.until, 'indefinite');
  assert.equal((await indefinite.gate.begin(NEXT, AHEAD + 1_000_000)).allowed, false);
});

test('unrelated observations never rebase or shorten a previously stored merchant floor', async () => {
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
  await gate.begin(FIRST, AHEAD);
  await gate.restrict(FIRST, AHEAD, {kind: 'retry-after', restriction: {until: START + 500_000, reason: 'rate-limited', advertised: true}});
  const original = (await gate.status()).state.restriction;
  await gate.restrict(NEXT, START, {kind: 'authentication-refused'});
  assert.deepEqual((await gate.status()).state.restriction, original);
  await gate.restrict(NEXT, START, {kind: 'local-backoff', restriction: {until: START + 60_000, reason: 'request-failed', advertised: false}});
  const after = (await gate.status()).state; assert.deepEqual(after.restriction, original);
  assert.equal(after.backoff?.until, AHEAD + 60_000); assert.equal(after.authenticationRefused, true);
});

test('matching completion applies the same received-duration floor for both restriction channels', async () => {
  for (const advertised of [true, false]) {
    const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
    await gate.begin(FIRST, AHEAD);
    const state = await gate.finish(FIRST, START, {until: START + 120_000, reason: 'rate-limited', advertised});
    assert.equal((advertised ? state.restriction : state.backoff)?.until, AHEAD + 120_000);
    assert.equal((await gate.begin(NEXT, START + 1)).allowed, false);
  }
});

test('rebasing beyond the safe Date range fails closed without converting a real wait to zero', async () => {
  const maximum = 8_640_000_000_000_000;
  for (const advertised of [true, false]) {
    const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage);
    await gate.begin(FIRST, maximum - 1);
    const state = await gate.restrict(FIRST, 0, {kind: advertised ? 'retry-after' : 'local-backoff',
      restriction: {until: 120_000, reason: 'rate-limited', advertised}});
    assert.equal((advertised ? state.restriction : state.backoff)?.until, 'indefinite');
    assert.equal((await gate.begin(NEXT, maximum)).allowed, false);
  }
});

test('initial rate hints cannot understate a stronger concurrently recorded floor or operator backoff', async () => {
  for (const advertised of [true, false]) {
    const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage); let calls = 0;
    const adapter = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
      profileURL: 'https://nulaya-search.example.org/source/nulaya-catalog-profile.json', productURL: () => undefined,
      gate, now: () => START, fetchImpl: async () => {calls++;
        await gate.restrict(NEXT, START, {kind: advertised ? 'retry-after' : 'local-backoff', restriction: {
          until: START + 300_000, reason: advertised ? 'rate-limited' : 'request-failed', advertised}});
        return new Response(null, {status: 429, headers: {'retry-after': '120'}});
      }});
    const initial = await adapter.lookup({model: 'MWT5284'}), blocked = await adapter.lookup({model: 'MWT5284'});
    if (advertised) {
      assert.deepEqual(initial, {status: 'unavailable', reason: 'rate-limited', retryAfterSeconds: 300});
      assert.deepEqual(blocked, initial);
    } else {
      assert.deepEqual(initial, {status: 'unavailable', reason: 'rate-limited'});
      assert.equal('retryAfterSeconds' in blocked, false);
    }
    assert.equal(calls, 1); assert.equal((await gate.begin(NEXT, START + 299_999)).allowed, false);
  }
});

test('settled retry metadata does not relabel caller timeout or authentication-refusal outcomes', async () => {
  const auth = await received(401, undefined, START, START);
  assert.deepEqual(auth.outcome, {status: 'unavailable', reason: 'request-failed'});
  assert.equal(auth.state.authenticationRefused, true);
  const fixture = catalogFixtureStorage(), gate = new MerchantCatalogState(fixture.storage), caller = new AbortController();
  const adapter = createMerchantCatalogAdapter({merchantId: 'aya', endpoint: 'https://www.aya.app/api/ucp/mcp',
    profileURL: 'https://nulaya-search.example.org/source/nulaya-catalog-profile.json', productURL: () => undefined,
    gate, now: () => START, fetchImpl: async () => {queueMicrotask(() => caller.abort());
      return new Response(null, {status: 429, headers: {'retry-after': '120'}});}});
  assert.deepEqual(await adapter.lookup({model: 'MWT5284', signal: caller.signal}), {status: 'unavailable', reason: 'timeout'});
  assert.equal((await gate.status()).state.restriction?.until, START + 120_000);
});
