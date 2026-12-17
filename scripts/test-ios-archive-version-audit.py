#!/usr/bin/env python3
"""Offline archive metadata fixtures; never execute the native builder or Apple tools."""
import ast
from pathlib import Path
import plistlib
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("native-build.sh")
embedded = SCRIPT.read_text().split("<<'PY'\n", 1)[1].rsplit("\nPY", 1)[0]
# Compile only the real archive reader/auditor. No top-level builder code, shared
# lock, source snapshot, dependency installation, device or account command runs.
auditor_node = next(node for node in ast.parse(embedded).body
                    if isinstance(node, ast.FunctionDef) and node.name == "inspect_ios_archive_versions")
namespace = {"plistlib": plistlib, "BuildFailure": RuntimeError}
exec(compile(ast.Module(body=[auditor_node], type_ignores=[]), str(SCRIPT), "exec"), namespace)
inspect_archive = namespace["inspect_ios_archive_versions"]


class ArchiveVersionMetadataTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="nulaya-ios-archive-versions-")
        self.addCleanup(self.temporary.cleanup)
        self.archive = Path(self.temporary.name) / "Fixture.xcarchive"
        self.app = self.archive / "Products/Applications/Fixture.app"
        self.app.mkdir(parents=True)
        # The wrapper intentionally looks valid even when a test corrupts the
        # actual app plist. A gate that reads only this wrapper would miss it.
        (self.archive / "Info.plist").write_bytes(plistlib.dumps({
            "ApplicationProperties": {"CFBundleShortVersionString": "1.0.0", "CFBundleVersion": "7"},
        }))
        self.config = {"version": "1.0.0", "ios": {"buildNumber": "7"}}
        self.info = {"CFBundleIdentifier": "com.fixture.archive",
                     "CFBundleShortVersionString": "1.0.0", "CFBundleVersion": "7",
                     "DTPlatformName": "iphoneos"}
        self.write_info(self.info)

    def write_info(self, info):
        (self.app / "Info.plist").write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))

    def test_configured_root_version_and_build_are_read_from_actual_app(self):
        app, info, metadata = inspect_archive(self.archive, self.config)
        self.assertEqual(app, self.app)
        self.assertEqual(info["CFBundleIdentifier"], "com.fixture.archive")
        self.assertEqual(metadata["CFBundleShortVersionString"], "1.0.0")
        self.assertEqual(metadata["CFBundleVersion"], "7")
        self.assertEqual(metadata["versionSource"], "version")
        self.assertEqual(metadata["buildNumberSource"], "ios.buildNumber")
        self.assertTrue(metadata["matchesExpoConfiguration"])

    def test_ios_override_wins_over_root_version(self):
        config = {"version": "0.1.0", "ios": {"version": "1.0.0", "buildNumber": "7"}}
        self.assertEqual(inspect_archive(self.archive, config)[2]["versionSource"], "ios.version")
        self.write_info({**self.info, "CFBundleShortVersionString": "0.1.0"})
        with self.assertRaisesRegex(RuntimeError, "CFBundleShortVersionString"):
            inspect_archive(self.archive, config)

    def test_absent_build_number_accepts_sdk_58_default_one(self):
        self.write_info({**self.info, "CFBundleVersion": "1"})
        for config in [{"version": "1.0.0"}, {"version": "1.0.0", "ios": {}}]:
            with self.subTest(config=config):
                metadata = inspect_archive(self.archive, config)[2]
                self.assertEqual(metadata["CFBundleVersion"], "1")
                self.assertEqual(metadata["buildNumberSource"], "expo-sdk-58-default")
        with self.assertRaisesRegex(RuntimeError, "CFBundleVersion"):
            inspect_archive(self.archive, self.config)

    def test_wrong_marketing_version_is_not_hidden_by_valid_archive_wrapper(self):
        for version in ["0.1.0", "1.0", "1.0.1"]:
            with self.subTest(version=version):
                self.write_info({**self.info, "CFBundleShortVersionString": version})
                with self.assertRaisesRegex(RuntimeError, "CFBundleShortVersionString"):
                    inspect_archive(self.archive, self.config)

    def test_wrong_build_number_is_rejected_without_numeric_normalization(self):
        for build in ["1", "8", "007", "7.0"]:
            with self.subTest(build=build):
                self.write_info({**self.info, "CFBundleVersion": build})
                with self.assertRaisesRegex(RuntimeError, "CFBundleVersion"):
                    inspect_archive(self.archive, self.config)

    def test_missing_or_non_string_version_fields_are_rejected(self):
        for key in ["CFBundleShortVersionString", "CFBundleVersion"]:
            for value in [None, 7, ""]:
                with self.subTest(key=key, value=value):
                    info = {**self.info}
                    if value is None:
                        del info[key]
                    else:
                        info[key] = value
                    self.write_info(info)
                    with self.assertRaisesRegex(RuntimeError, key):
                        inspect_archive(self.archive, self.config)

    def test_missing_or_ambiguous_app_bundle_cannot_produce_version_receipt(self):
        second = self.app.with_name("Another.app")
        second.mkdir()
        with self.assertRaisesRegex(RuntimeError, "Expected one app"):
            inspect_archive(self.archive, self.config)
        second.rmdir()
        (self.app / "Info.plist").unlink()
        self.app.rmdir()
        with self.assertRaisesRegex(RuntimeError, "Expected one app"):
            inspect_archive(self.archive, self.config)


if __name__ == "__main__":
    unittest.main()
