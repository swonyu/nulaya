#!/usr/bin/env python3
"""Offline DEX shape regressions; no Android tooling or device is started."""
import importlib.util
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('audit', Path(__file__).with_name('audit-android-workmanager.py'))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


def uleb(number):
    output = bytearray()
    while True:
        byte = number & 127
        number >>= 7
        output.append(byte | (128 if number else 0))
        if not number:
            return output


def fixture(*, constructor=True, access=0x10001, parameters=0, code=True, class_access=0x11):
    data = bytearray(512)
    data[:8] = b'dex\n039\0'
    def word(offset, value):
        struct.pack_into('<I', data, offset, value)
    for offset, value in [(32, 512), (36, 112), (40, 0x12345678),
                          (56, 4), (60, 112), (64, 3), (68, 128),
                          (72, 1), (76, 140), (88, 1), (92, 152),
                          (96, 1), (100, 160)]:
        word(offset, value)
    cursor = 288
    for index, text in enumerate([audit.TARGET, 'V', 'I', '<init>']):
        value = uleb(len(text)) + text.encode() + b'\0'
        word(112 + index * 4, cursor)
        data[cursor:cursor + len(value)] = value
        cursor += len(value)
    for index in range(3):
        word(128 + index * 4, index)
    struct.pack_into('<III', data, 140, 1, 1, 272 if parameters else 0)
    word(272, parameters)
    if parameters:
        struct.pack_into('<H', data, 276, 2)
    struct.pack_into('<HHI', data, 152, 0, 0, 3)
    struct.pack_into('<8I', data, 160, 0, class_access, 0xffffffff, 0, 0xffffffff, 0, 240, 0)
    word(220, 1)
    data[224:226] = b'\x0e\x00'  # return-void
    class_data = bytearray([0, 0, int(constructor), 0])
    if constructor:
        class_data += uleb(0) + uleb(access) + uleb(208 if code else 0)
    data[240:240 + len(class_data)] = class_data
    return bytes(data)


class ConstructorAuditTests(unittest.TestCase):
    def apk(self, entries, expected=None):
        with tempfile.TemporaryDirectory(prefix='nulaya-dex-test-') as root:
            filename = Path(root) / 'test.apk'
            with zipfile.ZipFile(filename, 'w') as archive:
                for name, content in entries:
                    archive.writestr(name, content)
            return audit.audit_apk(filename, expected)

    def test_public_zero_argument_constructor_is_accepted(self):
        result = self.apk([('classes.dex', fixture())])
        self.assertTrue(result['passed'])
        self.assertEqual(result['classes'][0]['constructors'][0]['parameterCount'], 0)
        self.assertFalse(result['installedStartupTested'])

    def test_actual_regression_class_survives_without_constructor(self):
        result = self.apk([('classes.dex', fixture(constructor=False))])
        self.assertFalse(result['passed'])
        self.assertEqual(result['classes'][0]['classDataCounts'][2], 0)

    def test_private_or_argument_constructor_does_not_satisfy_reflection(self):
        for options in [{'access': 0x10002}, {'parameters': 1}, {'code': False},
                        {'access': 0x10101}, {'class_access': 0x411}]:
            with self.subTest(options=options):
                self.assertFalse(self.apk([('classes.dex', fixture(**options))])['passed'])

    def test_multidex_target_is_found_but_duplicate_class_is_refused(self):
        self.assertTrue(self.apk([('classes2.dex', fixture())])['passed'])
        self.assertFalse(self.apk([('classes.dex', fixture()), ('classes2.dex', fixture())])['passed'])

    def test_malformed_offsets_and_truncated_dex_fail_closed(self):
        for content in [fixture()[:100], fixture()[:500], b'not a dex']:
            with self.subTest(size=len(content)):
                with self.assertRaises(audit.AuditError):
                    self.apk([('classes.dex', content)])
        content = bytearray(fixture())
        struct.pack_into('<I', content, 184, 999999)
        with self.assertRaises(audit.AuditError):
            self.apk([('classes.dex', content)])

    def test_no_dex_and_wrong_expected_artifact_hash_fail_closed(self):
        with self.assertRaises(audit.AuditError):
            self.apk([('assets/ignored.dex', fixture())])
        with self.assertRaisesRegex(audit.AuditError, 'apk-hash-mismatch'):
            self.apk([('classes.dex', fixture())], '0' * 64)


if __name__ == '__main__':
    unittest.main()
