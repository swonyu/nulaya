import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Exercise the real launcher main function with all child processes, sockets,
// file writes, signals and URL operations mocked. Only synthetic strings enter it.
const runner = fileURLToPath(new URL('../run-local.py', import.meta.url));
function captured(provider: string) {
  const code = `
import contextlib, importlib.util, io, json, os, sys
from unittest.mock import patch, MagicMock
spec = importlib.util.spec_from_file_location('nulaya_local_runner_fixture', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
environment = {
 'PATH': '/fixture/bin:/usr/bin:/bin', 'HOME': '/fixture/home', 'LANG': 'en_US.UTF-8',
 'TMPDIR': '/fixture/tmp', 'HTTPS_PROXY': 'https://proxy.fixture:8443',
 'NO_PROXY': 'localhost,127.0.0.1', 'SSL_CERT_FILE': '/fixture/ca.pem',
 'NODE_EXTRA_CA_CERTS': '/fixture/node-ca.pem', 'SEARCH_PROVIDER': sys.argv[2],
 'TAVILY_API_KEY': 'synthetic-key-never-sent', 'TAVILY_BUDGET_TOKEN': 'synthetic-token',
 'TAVILY_BUDGET_ADMIN_TOKEN': 'synthetic-admin', 'TAVILY_BUDGET_ORIGIN': 'https://budget.fixture',
 'SEARXNG_BASE_URL': 'https://ambient.fixture', 'SEARXNG_SECRET': 'synthetic-ambient-secret',
 'TRUSTED_PROXY_IPS': '192.0.2.9', 'NODE_OPTIONS': '--require /fixture/unapproved.cjs',
 'PYTHONPATH': '/fixture/unapproved', 'UNRELATED_OWNER_SECRET': 'synthetic-owner-secret',
}
children = []
def spawn(command, **options):
 child = MagicMock(); child.poll.return_value = None; child.wait.return_value = 0
 children.append((command, options, child)); return child
opener = MagicMock(); opener.open.return_value.read.return_value = b'{"results":[{"id":"synthetic"}]}'
temporary = MagicMock(); temporary.__enter__.return_value = '/fixture/temporary'
arguments = [sys.argv[1], '--searx-source', '/fixture/searx', '--python', '/fixture/venv/bin/python',
 '--api-port', '8787', '--searx-port', '8891', '--cors-origins', 'https://app.fixture', '--check-query', 'synthetic-only']
with patch.dict(os.environ, environment, clear=True), patch.object(sys, 'argv', arguments), \\
 patch.object(m.Path, 'is_file', return_value=True), patch.object(m.Path, 'write_text'), patch.object(m.Path, 'chmod'), \\
 patch.object(m.tempfile, 'TemporaryDirectory', return_value=temporary), patch.object(m.signal, 'signal'), \\
 patch.object(m.subprocess, 'Popen', side_effect=spawn), patch.object(m.socket, 'create_connection', return_value=MagicMock()), \\
 patch.object(m.urllib.request, 'build_opener', return_value=opener), contextlib.redirect_stdout(io.StringIO()):
 status = m.main()
print(json.dumps({'status': status, 'children': [{'command': cmd, 'env': options['env'],
 'terminated': child.terminate.call_count, 'waited': child.wait.call_count} for cmd, options, child in children],
 'mockRequests': opener.open.call_count}))
`;
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', code, runner, provider], {
    env: {PATH: process.env.PATH ?? '/usr/bin:/bin'}, encoding: 'utf8', timeout: 10_000,
  })) as {status: number; children: Array<{command: string[]; env: Record<string, string>; terminated: number; waited: number}>; mockRequests: number};
}

test('local runner always chooses its owned SearXNG service despite an ambient paid or disabled provider', () => {
  for (const provider of ['tavily', 'disabled', 'unreviewed']) {
    const run = captured(provider), api = run.children[1];
    assert.equal(run.status, 0);
    assert.equal(api.env.SEARCH_PROVIDER, 'searxng');
    assert.equal(api.env.SEARXNG_BASE_URL, 'http://127.0.0.1:8891');
  }
});

test('local runner keeps process and reviewed proxy/certificate settings while removing unrelated credentials and injection settings', () => {
  const run = captured('tavily');
  for (const child of run.children) {
    for (const key of ['TAVILY_API_KEY', 'TAVILY_BUDGET_TOKEN', 'TAVILY_BUDGET_ADMIN_TOKEN', 'TAVILY_BUDGET_ORIGIN',
      'SEARXNG_SECRET', 'TRUSTED_PROXY_IPS', 'NODE_OPTIONS', 'PYTHONPATH', 'UNRELATED_OWNER_SECRET']) {
      assert.equal(Object.hasOwn(child.env, key), false, key);
    }
    assert.equal(child.env.PATH, '/fixture/bin:/usr/bin:/bin');
    assert.equal(child.env.HOME, '/fixture/home');
    assert.equal(child.env.LANG, 'en_US.UTF-8');
    assert.equal(child.env.HTTPS_PROXY, 'https://proxy.fixture:8443');
    assert.equal(child.env.SSL_CERT_FILE, '/fixture/ca.pem');
    assert.equal(child.env.NODE_EXTRA_CA_CERTS, '/fixture/node-ca.pem');
  }
});

test('local runner supplies child-specific configuration and reaps both mocked children', () => {
  const run = captured('searxng');
  assert.equal(run.children.length, 2);
  assert.equal(run.children[0].env.SEARXNG_SETTINGS_PATH, '/fixture/temporary/settings.yml');
  assert.equal(run.children[1].env.HOST, '127.0.0.1');
  assert.equal(run.children[1].env.PORT, '8787');
  assert.equal(run.children[1].env.CORS_ORIGINS, 'https://app.fixture');
  assert.equal(run.mockRequests, 1);
  for (const child of run.children) {assert.equal(child.terminated, 1); assert.equal(child.waited, 1);}
});
