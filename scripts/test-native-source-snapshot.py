#!/usr/bin/env python3
"""Exercise only the embedded snapshot function with synthetic Git worktrees."""
import ast
import hashlib
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / 'native-build.sh'
SOURCE = SCRIPT.read_text().split("<<'PY'\n", 1)[1].rsplit('\nPY', 1)[0]
TREE = ast.parse(SOURCE)
FUNCTION = next(node for node in TREE.body if isinstance(node, ast.FunctionDef) and node.name == 'snapshot_source')
FIXTURE = 'services/search/test/fixtures/aya-catalog-synthetic.json'

class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='nulaya-snapshot-fixture-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.repository = self.base / 'repository'
        self.repository.mkdir()
        self.environment = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
        self.environment.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                                GIT_OPTIONAL_LOCKS='0', LC_ALL='C')
        self.git(self.repository, 'init', '--quiet')
        self.inputs = {
            '.gitignore': '*.p8\n*.p12\n.env*\napps/mobile/ios/\n',
            'apps/mobile/app.json': '{"expo":{"name":"Synthetic"}}',
            'apps/mobile/assets/icon.png': 'SYNTHETIC IMAGE',
            'apps/mobile/config/plugin.cjs': 'module.exports = {};',
            'apps/mobile/package-lock.json': '{"lockfileVersion":3}',
            'scripts/fixture.sh': '#!/bin/sh\nexit 0\n',
            FIXTURE: '{"fixture":"synthetic"}',
            'services/search/evidence/private-note.json': '{"mustNotCopy":true}',
        }
        for name, value in self.inputs.items():
            path = self.repository / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(value)
        (self.repository / 'scripts/fixture.sh').chmod(0o755)
        self.git(self.repository, 'add', '--all')
        self.git(self.repository, 'commit', '--quiet', '-m', 'Synthetic source fixture')
        self.root = self.base / 'worktree'
        self.git(self.repository, 'worktree', 'add', '--quiet', '--detach', str(self.root), 'HEAD')

    def git(self, cwd, *args):
        return subprocess.run(['git', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
                               '-c', 'user.name=Local Fixture', '-c', 'user.email=fixture@localhost',
                               '-C', str(cwd), *args], env=self.environment, check=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout

    def snapshot(self):
        namespace = {'root': self.root, 'Path': Path, 'hashlib': hashlib, 'os': os,
                     'stat': stat, 'shutil': shutil, 'subprocess': subprocess, 'BuildFailure': RuntimeError}
        exec(compile(ast.Module(body=[FUNCTION], type_ignores=[]), 'snapshot_function_only', 'exec'), namespace)
        destination = self.base / 'snapshot'
        result = namespace['snapshot_source'](destination)
        return destination, result

    def test_only_tracked_source_and_one_fixture_are_copied_from_a_worktree(self):
        self.assertTrue((self.root / '.git').is_file())
        for name in ['local-signing.p8', 'local-signing.p12', '.env', 'untracked-code.ts']:
            (self.root / name).write_text('SYNTHETIC NOT A SECRET')
        generated = self.root / 'apps/mobile/ios/generated.plist'
        generated.parent.mkdir(); generated.write_text('SYNTHETIC GENERATED INPUT')
        destination, result = self.snapshot()
        copied = {path.relative_to(destination).as_posix() for path in destination.rglob('*') if path.is_file()}
        expected = set(self.inputs) - {'services/search/evidence/private-note.json'}
        self.assertEqual(copied, expected)
        for name in expected:
            self.assertEqual((destination / name).read_text(), self.inputs[name])
        self.assertTrue((destination / 'scripts/fixture.sh').stat().st_mode & 0o111)
        self.assertEqual(result['requiredTestFixtures'][0]['sha256'], hashlib.sha256(self.inputs[FIXTURE].encode()).hexdigest())

    def test_snapshot_hash_covers_the_declared_fixture_and_all_copied_files(self):
        destination, first = self.snapshot()
        digest = hashlib.sha256()
        files = sorted(path for path in destination.rglob('*') if path.is_file())
        for path in files:
            digest.update(path.relative_to(destination).as_posix().encode() + b'\0')
            digest.update(hashlib.sha256(path.read_bytes()).digest())
        self.assertEqual(first['fileCount'], len(files))
        self.assertEqual(first['sha256'], digest.hexdigest())
        shutil.rmtree(destination)
        (self.root / FIXTURE).write_text('{"products":["updated fixture"]}')
        self.git(self.root, 'commit', '--quiet', '-am', 'Update synthetic fixture')
        _, updated = self.snapshot()
        self.assertNotEqual(first['sha256'], updated['sha256'])

    def test_fixture_must_still_be_a_regular_file(self):
        fixture = self.root / FIXTURE
        fixture.unlink()
        fixture.mkdir()
        with self.assertRaises(RuntimeError):
            self.snapshot()
        fixture.rmdir()
        os.mkfifo(fixture)
        with self.assertRaises(RuntimeError):
            self.snapshot()

    def test_linked_fixture_parent_is_rejected(self):
        parent = (self.root / FIXTURE).parent
        outside = self.base / 'outside'
        parent.rename(outside)
        parent.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(RuntimeError):
            self.snapshot()

    def test_even_tracked_signing_material_cannot_enter_a_snapshot(self):
        (self.root / 'accidental.p12').write_text('SYNTHETIC NOT A CERTIFICATE')
        self.git(self.root, 'add', '--force', 'accidental.p12')
        self.git(self.root, 'commit', '--quiet', '-m', 'Synthetic tracked forbidden file')
        with self.assertRaisesRegex(RuntimeError, 'credential|signing'):
            self.snapshot()

    def test_dirty_tracked_source_is_rejected(self):
        (self.root / 'apps/mobile/app.json').write_text('{"changed":true}')
        with self.assertRaisesRegex(RuntimeError, 'clean|changed'):
            self.snapshot()

    def test_tracked_symlink_escape_is_rejected_without_following_it(self):
        target = self.base / 'outside.txt'; target.write_text('SYNTHETIC OUTSIDE DATA')
        (self.root / 'linked.txt').symlink_to(target)
        self.git(self.root, 'add', 'linked.txt')
        self.git(self.root, 'commit', '--quiet', '-m', 'Synthetic link fixture')
        with self.assertRaisesRegex(RuntimeError, 'regular|link'):
            self.snapshot()
        self.assertEqual(target.read_text(), 'SYNTHETIC OUTSIDE DATA')

    def test_missing_declared_fixture_cannot_be_silently_omitted(self):
        self.git(self.root, 'rm', FIXTURE)
        self.git(self.root, 'commit', '--quiet', '-m', 'Synthetic missing fixture')
        with self.assertRaisesRegex(RuntimeError, 'fixture'):
            self.snapshot()

if __name__ == '__main__':
    unittest.main(verbosity=2)
