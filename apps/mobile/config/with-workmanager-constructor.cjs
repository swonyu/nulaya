const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const BEGIN = '# BEGIN Nulaya: reflected WorkManager database constructor';
const END = '# END Nulaya: reflected WorkManager database constructor';
const RULE = '-keep class androidx.work.impl.WorkDatabase_Impl {\n    public <init>();\n}';

function ensureWorkManagerConstructorRule(contents) {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const block = [BEGIN, RULE.replaceAll('\n', newline), END].join(newline);
  const beginCount = contents.split(BEGIN).length - 1;
  const endCount = contents.split(END).length - 1;
  if (beginCount || endCount) {
    const start = contents.indexOf(block);
    const end = start + block.length;
    if (beginCount !== 1 || endCount !== 1 || start < 0
        || (start !== 0 && contents[start - 1] !== '\n')
        || (end !== contents.length && !contents.slice(end).startsWith(newline))) {
      throw new Error('Nulaya WorkManager constructor rule has an unexpected marker block.');
    }
    return contents;
  }
  return contents + (contents.endsWith('\n') || contents.length === 0 ? '' : newline)
    + newline + block + newline;
}

async function patchWorkManagerProguard(androidRoot) {
  // Expo has already generated this file. Never create or follow a replacement
  // file, and retain the project's other ProGuard rules and file permissions.
  const appRoot = path.join(androidRoot, 'app');
  for (const directory of [androidRoot, appRoot]) {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Nulaya WorkManager rules require a regular generated Android directory.');
    }
  }
  const filename = path.join(appRoot, 'proguard-rules.pro');
  const handle = await fs.open(filename, constants.O_RDWR | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Nulaya WorkManager rules require a regular ProGuard file.');
    const original = await handle.readFile('utf8');
    const next = ensureWorkManagerConstructorRule(original);
    if (next !== original) {
      const buffer = Buffer.from(next, 'utf8');
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, offset);
        if (!bytesWritten) throw new Error('Nulaya WorkManager rule write did not complete.');
        offset += bytesWritten;
      }
      await handle.truncate(buffer.length);
    }
  } finally {
    await handle.close();
  }
}

function withWorkManagerConstructor(config) {
  return withDangerousMod(config, ['android', async (modConfig) => {
    await patchWorkManagerProguard(modConfig.modRequest.platformProjectRoot);
    return modConfig;
  }]);
}

module.exports = withWorkManagerConstructor;
module.exports.ensureWorkManagerConstructorRule = ensureWorkManagerConstructorRule;
module.exports.patchWorkManagerProguard = patchWorkManagerProguard;
