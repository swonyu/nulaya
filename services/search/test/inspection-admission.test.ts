import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import type { ClientRequest } from 'node:http';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createDitharServer } from '../src/server.ts';
import { SearchService } from '../src/search.ts';
import { ProductInspector } from '../src/inspect.ts';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {resolve = done;});
  return {promise, resolve};
}

async function fixture(t: TestContext, {blockInspections = false}: {blockInspections?: boolean} = {}) {
  let inspections = 0;
  const begun = [deferred(), deferred()];
  const gate = deferred();
  const stalled: Array<{req: ClientRequest; closed: Promise<void>}> = [];
  const inspector = new ProductInspector();
  // No merchant traffic: exercise the real HTTP admission boundary with an
  // explicitly controlled fixture operation behind it.
  inspector.inspect = async (url) => {
    const current = inspections++;
    begun[current]?.resolve();
    if (blockInspections) await gate.promise;
    return {status: 'ok', sourceUrl: url, observedAt: new Date().toISOString(), products: [], warnings: []};
  };
  const server = createDitharServer({search: new SearchService(), inspector});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  t.after(async () => {
    gate.resolve();
    for (const {req} of stalled) req.destroy();
    await Promise.all(stalled.map(({closed}) => closed));
    await nextTurn();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const post = async (body = JSON.stringify({url: 'https://merchant.example.org/abaya'}), contentType = 'application/json') => {
    const response = await fetch(`http://127.0.0.1:${port}/v1/inspect`, {
      method: 'POST', headers: {'content-type': contentType}, body,
    });
    return {status: response.status, body: await response.json()};
  };
  const incompleteBody = async () => {
    const received = once(server, 'request');
    const req = request({hostname: '127.0.0.1', port, path: '/v1/inspect', method: 'POST',
      headers: {'content-type': 'application/json', 'content-length': '1000'}, agent: false});
    req.on('error', () => {});
    req.on('response', (res) => res.resume());
    req.flushHeaders();
    const [incoming] = await received;
    const closed = once(incoming, 'close').then(() => undefined, () => undefined);
    stalled.push({req, closed});
  };
  return {post, incompleteBody, inspections: () => inspections, begun, release: gate.resolve};
}

test('incomplete request bodies do not reserve the two inspection-operation slots', {timeout: 5000}, async (t) => {
  const f = await fixture(t);
  await f.incompleteBody();
  await f.incompleteBody();
  assert.equal(f.inspections(), 0, 'Receiving a request body is not merchant inspection work.');
  const valid = await f.post();
  assert.equal(valid.status, 200, 'A complete valid request must proceed while other clients have not submitted their bodies.');
  assert.equal(valid.body.status, 'ok');
  assert.equal(f.inspections(), 1);
});

test('body errors retain their precise responses before actual-operation admission', {timeout: 5000}, async (t) => {
  const f = await fixture(t, {blockInspections: true});
  const first = f.post(); await f.begun[0].promise;
  const second = f.post(); await f.begun[1].promise;
  for (const row of [
    {body: '{invalid', type: 'application/json', status: 400, error: 'invalid-json'},
    {body: JSON.stringify({url: 1}), type: 'application/json', status: 400, error: 'invalid-url'},
    {body: JSON.stringify({url: 'x'.repeat(9000)}), type: 'application/json', status: 413, error: 'body-too-large'},
    {body: '{}', type: 'text/plain', status: 415, error: 'content-type'},
  ]) {
    const response = await f.post(row.body, row.type);
    assert.equal(response.status, row.status, row.error);
    assert.equal(response.body.error, row.error);
    assert.equal(f.inspections(), 2, 'Invalid input must not start another inspection operation.');
  }
  f.release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});

test('two running inspections still reject a complete third request and release capacity afterward', {timeout: 5000}, async (t) => {
  const f = await fixture(t, {blockInspections: true});
  const first = f.post(); await f.begun[0].promise;
  const second = f.post(); await f.begun[1].promise;
  const third = await f.post();
  assert.equal(third.status, 503);
  assert.equal(third.body.error, 'busy');
  assert.equal(f.inspections(), 2, 'The operation cap must remain two.');
  f.release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  const retry = await f.post();
  assert.equal(retry.status, 200);
  assert.equal(f.inspections(), 3);
});
