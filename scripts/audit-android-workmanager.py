#!/usr/bin/env python3
"""Audit the reflected WorkManager constructor in an actual release APK.

Uses only Python's standard library. This proves the inspected APK's DEX shape,
not its source attribution or successful startup; pair it with the build receipt
and installed-device evidence. It never extracts or executes APK contents.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import sys
import zipfile

TARGET = 'Landroidx/work/impl/WorkDatabase_Impl;'
MAX_DEX_BYTES = 128 * 1024 * 1024


class AuditError(ValueError):
    pass


class Dex:
    def __init__(self, data):
        self.data = data
        if len(data) < 112 or data[:4] != b'dex\n' or data[7:8] != b'\0':
            raise AuditError('invalid-dex-header')
        if data[4:7] not in (b'035', b'037', b'038', b'039', b'040', b'041'):
            raise AuditError('unsupported-dex-version')
        if self.u32(32) != len(data) or not 112 <= self.u32(36) <= len(data):
            raise AuditError('invalid-dex-size')
        if self.u32(40) != 0x12345678:
            raise AuditError('unsupported-dex-endian')
        self.strings = self.table(56, 4)
        self.types = self.table(64, 4)
        self.protos = self.table(72, 12)
        self.methods = self.table(88, 8)
        self.classes = self.table(96, 32)

    def bounds(self, offset, size):
        if offset < 0 or size < 0 or offset > len(self.data) - size:
            raise AuditError('dex-offset-out-of-bounds')

    def u32(self, offset):
        self.bounds(offset, 4)
        return struct.unpack_from('<I', self.data, offset)[0]

    def table(self, header_offset, width):
        count, offset = self.u32(header_offset), self.u32(header_offset + 4)
        if count > 1_000_000 or (count and offset < 112):
            raise AuditError('invalid-dex-table')
        self.bounds(offset, count * width)
        return count, offset

    def entry(self, table, index, width):
        count, offset = table
        if not 0 <= index < count:
            raise AuditError('dex-index-out-of-bounds')
        return offset + index * width

    def uleb(self, offset):
        result = 0
        for index in range(5):
            self.bounds(offset, 1)
            byte = self.data[offset]
            offset += 1
            if index == 4 and byte > 15:
                raise AuditError('invalid-dex-uleb')
            result |= (byte & 0x7f) << (index * 7)
            if not byte & 0x80:
                return result, offset
        raise AuditError('invalid-dex-uleb')

    def string(self, index):
        offset = self.u32(self.entry(self.strings, index, 4))
        _, offset = self.uleb(offset)
        end = self.data.find(b'\0', offset, min(len(self.data), offset + 65536))
        if end < 0:
            raise AuditError('invalid-dex-string')
        # The inspected descriptors and method names are ASCII. Other DEX
        # strings may use modified UTF-8, so decode them without logging them.
        return self.data[offset:end].decode('utf-8', errors='replace')

    def type_name(self, index):
        return self.string(self.u32(self.entry(self.types, index, 4)))

    def method(self, index, access, code_offset):
        offset = self.entry(self.methods, index, 8)
        owner, proto, name = struct.unpack_from('<HHI', self.data, offset)
        proto_offset = self.entry(self.protos, proto, 12)
        parameters = self.u32(proto_offset + 8)
        count = self.u32(parameters) if parameters else 0
        if count > 65535:
            raise AuditError('invalid-dex-parameters')
        if parameters:
            self.bounds(parameters + 4, count * 2)
        if code_offset:
            self.bounds(code_offset, 16)
            instructions = self.u32(code_offset + 12)
            if instructions == 0:
                raise AuditError('empty-dex-code-item')
            self.bounds(code_offset + 16, instructions * 2)
        return {
            'owner': self.type_name(owner), 'name': self.string(name),
            'returnType': self.type_name(self.u32(proto_offset + 4)),
            'parameterCount': count, 'accessFlags': access,
            'codePresent': bool(code_offset),
        }

    def target_classes(self):
        results = []
        for index in range(self.classes[0]):
            offset = self.entry(self.classes, index, 32)
            class_index, access = self.u32(offset), self.u32(offset + 4)
            if self.type_name(class_index) != TARGET:
                continue
            cursor = self.u32(offset + 24)
            counts = []
            methods = []
            if cursor:
                for _ in range(4):
                    count, cursor = self.uleb(cursor)
                    if count > 1_000_000:
                        raise AuditError('invalid-class-data-count')
                    counts.append(count)
                for _ in range(counts[0] + counts[1]):
                    _, cursor = self.uleb(cursor)
                    _, cursor = self.uleb(cursor)
                for count in counts[2:]:
                    method_index = 0
                    for _ in range(count):
                        delta, cursor = self.uleb(cursor)
                        method_index += delta
                        flags, cursor = self.uleb(cursor)
                        code, cursor = self.uleb(cursor)
                        methods.append(self.method(method_index, flags, code))
            constructors = [m for m in methods if m['name'] == '<init>']
            good = [m for m in constructors if m['owner'] == TARGET
                    and m['parameterCount'] == 0 and m['returnType'] == 'V'
                    and m['accessFlags'] & 1 and not m['accessFlags'] & (0x100 | 0x400)
                    and m['codePresent']]
            results.append({'descriptor': TARGET, 'classAccessFlags': access,
                            'classDataCounts': counts or [0, 0, 0, 0],
                            'constructors': constructors,
                            'publicNoArgConstructorWithCode': len(good) == 1,
                            'publicConcreteClass': bool(access & 1) and not bool(access & (0x200 | 0x400))})
        return results


def audit_apk(filename, expected_sha256=None):
    digest = hashlib.sha256()
    with open(filename, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    sha = digest.hexdigest()
    if expected_sha256 is not None and sha != expected_sha256:
        raise AuditError('apk-hash-mismatch')
    classes = []
    with zipfile.ZipFile(filename) as archive:
        entries = [entry for entry in archive.infolist()
                   if re.fullmatch(r'classes(?:[2-9]|[1-9]\d+)?\.dex', entry.filename)]
        if not entries or len(entries) > 64 or len({e.filename for e in entries}) != len(entries):
            raise AuditError('invalid-apk-dex-entries')
        if sum(e.file_size for e in entries) > 512 * 1024 * 1024:
            raise AuditError('apk-dex-size-limit')
        for entry in entries:
            if entry.file_size > MAX_DEX_BYTES or entry.flag_bits & 1:
                raise AuditError('unsupported-apk-dex-entry')
            for result in Dex(archive.read(entry)).target_classes():
                classes.append({'dex': entry.filename, **result})
    passed = len(classes) == 1 and classes[0]['publicConcreteClass'] \
        and classes[0]['publicNoArgConstructorWithCode']
    return {'schemaVersion': 1, 'check': 'workmanager-reflected-constructor',
            'apkSha256': sha, 'apkBytes': Path(filename).stat().st_size,
            'targetClass': TARGET, 'classes': classes, 'passed': passed,
            'sourceAttribution': 'requires-exact-build-receipt',
            'installedStartupTested': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', required=True)
    parser.add_argument('--expected-sha256')
    parser.add_argument('--output')
    args = parser.parse_args()
    try:
        result = audit_apk(args.apk, args.expected_sha256)
    except (AuditError, OSError, ValueError, zipfile.BadZipFile) as error:
        result = {'schemaVersion': 1, 'passed': False, 'error': type(error).__name__,
                  'sourceAttribution': 'requires-exact-build-receipt',
                  'installedStartupTested': False}
    text = json.dumps(result, indent=2) + '\n'
    if args.output:
        Path(args.output).write_text(text)
    sys.stdout.write(text)
    return 0 if result['passed'] else 2


if __name__ == '__main__':
    raise SystemExit(main())
