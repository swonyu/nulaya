#!/usr/bin/env python3
"""Run owned SearXNG and the API in one local process environment, without paid services.

Requires an official SearXNG checkout already installed in the supplied Python environment.
No dependency installation, public-instance fallback, global config edits or external hosting.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request


def main() -> int:
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--searx-source', type=Path, required=True)
    parser.add_argument('--python', type=Path, required=True)
    parser.add_argument('--api-port', type=int, default=8787)
    parser.add_argument('--searx-port', type=int, default=8891)
    parser.add_argument('--cors-origins', default='http://localhost:8081,http://localhost:8082,http://127.0.0.1:8081,http://127.0.0.1:8082')
    parser.add_argument('--check-query', help='Run one real public query then stop; omit to serve until interrupted.')
    args = parser.parse_args()
    if not all(1024 <= port <= 65535 for port in [args.api_port, args.searx_port]) or args.api_port == args.searx_port:
        parser.error('Use two distinct unprivileged local ports.')
    source = args.searx_source.resolve()
    # Preserve the venv executable path: resolving its symlink would bypass that environment.
    python = args.python.absolute()
    if not (source / 'searx/webapp.py').is_file() or not python.is_file():
        parser.error('Provide an existing official SearXNG checkout and its installed Python environment.')
    # Preserve only process basics and the existing proxy/certificate route.
    # Provider credentials, budget endpoints and loader injection settings from
    # an unrelated shell must not reach either of these local child processes.
    environment_keys = (
        'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE',
        'TMPDIR', 'TMP', 'TEMP', 'TZ', 'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC',
        'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'VIRTUAL_ENV',
        'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy',
        'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE',
        'CURL_CA_BUNDLE', 'NODE_EXTRA_CA_CERTS', 'NODE_USE_ENV_PROXY',
    )
    child_environment = {key: os.environ[key] for key in environment_keys if key in os.environ}
    children: list[subprocess.Popen] = []
    stop = False

    def request_stop(_signal, _frame):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)
    with tempfile.TemporaryDirectory(prefix='dithar-search-') as temporary:
        config = Path(temporary) / 'settings.yml'
        settings = {
            'use_default_settings': {'engines': {'keep_only': ['google', 'duckduckgo']}},
            'general': {'debug': False, 'instance_name': 'Dithar local web search', 'enable_metrics': False},
            'search': {'safe_search': 1, 'autocomplete': '', 'default_lang': 'ar', 'formats': ['html', 'json']},
            'server': {'bind_address': '127.0.0.1', 'port': args.searx_port, 'secret_key': secrets.token_hex(32),
                       'base_url': f'http://127.0.0.1:{args.searx_port}/', 'limiter': False, 'public_instance': False, 'image_proxy': False},
            'outgoing': {'request_timeout': 6.0, 'max_request_timeout': 8.0},
            'engines': [{'name': name, 'disabled': False} for name in ['google', 'duckduckgo']],
        }
        # Honor the workspace's existing approved network route, without printing it.
        proxy = os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
        if proxy:
            settings['outgoing']['proxies'] = {'all://': proxy}
        config.write_text(json.dumps(settings))
        config.chmod(0o600)
        try:
            children.append(subprocess.Popen([str(python), '-m', 'searx.webapp'], cwd=source,
                                              env=dict(child_environment, SEARXNG_SETTINGS_PATH=str(config))))
            children.append(subprocess.Popen(['node', 'services/search/src/server.ts'], cwd=root,
                                              env=dict(child_environment, SEARCH_PROVIDER='searxng',
                                                       SEARXNG_BASE_URL=f'http://127.0.0.1:{args.searx_port}',
                                                       HOST='127.0.0.1', PORT=str(args.api_port), CORS_ORIGINS=args.cors_origins)))
            deadline = time.monotonic() + 40
            for port in [args.searx_port, args.api_port]:
                while not stop and time.monotonic() < deadline:
                    if any(child.poll() is not None for child in children):
                        raise RuntimeError('A local service exited before readiness. Inspect its error output.')
                    try:
                        with socket.create_connection(('127.0.0.1', port), timeout=0.2):
                            break
                    except OSError:
                        time.sleep(0.25)
                else:
                    raise RuntimeError('Local services did not become ready.')
            print(f'Dithar local API ready at http://127.0.0.1:{args.api_port}; upstream engine availability is checked per search.', flush=True)
            if args.check_query:
                url = f'http://127.0.0.1:{args.api_port}/v1/search?' + urllib.parse.urlencode({'q': args.check_query, 'language': 'ar'})
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                result = json.loads(opener.open(url, timeout=20).read())
                print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
                return 0 if result.get('results') else 2
            while not stop and all(child.poll() is None for child in children):
                time.sleep(0.5)
            return 0 if stop else 1
        finally:
            for child in children:
                if child.poll() is None:
                    child.terminate()
            for child in children:
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


if __name__ == '__main__':
    raise SystemExit(main())
