import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMeasurement, sanitizeMeasurements, type MeasurementKey } from './measurements.ts';

test('garment notes enforce the same inclusive field bounds at every entry point', () => {
  const limits: [MeasurementKey, number, number][] = [
    ['lengthCm', 30, 220], ['chestCm', 20, 150], ['shoulderCm', 20, 120], ['sleeveCm', 10, 150],
  ];
  for (const [key, minimum, maximum] of limits) {
    for (const value of [minimum, maximum]) {
      assert.deepEqual(parseMeasurement(key, String(value)), {
        status: 'valid', value: String(value), centimeters: value,
      });
    }
    for (const value of [minimum - 0.01, maximum + 0.01, 999]) {
      assert.equal(parseMeasurement(key, String(value)).status, 'invalid', `${key}: ${value}`);
      assert.equal(sanitizeMeasurements({ [key]: String(value) })[key], '');
    }
  }
});

test('Arabic and Persian digits and decimal separators preserve the entered quantity', () => {
  assert.deepEqual(sanitizeMeasurements({
    lengthCm: ' ١٣٧٫٢ ', chestCm: '۶۳,۵۰', shoulderCm: '٤٢.٢٥', sleeveCm: '٦٣٫٥',
  }), { lengthCm: '137.2', chestCm: '63.5', shoulderCm: '42.25', sleeveCm: '63.5' });
});

test('invalid or oversized notes are rejected in full instead of saved as a plausible prefix', () => {
  for (const raw of ['120.001', '120.00cm', '120.00<script>', '00120.0', '1e2', '1٬20',
    '120.', '12.0.0', '120,0,0', '-120', '+120', ' 1 20 ', '١٢٠\u0000', 'NaN', 'Infinity',
    '9'.repeat(1000), 120, null, undefined, {}, []]) {
    assert.equal(parseMeasurement('lengthCm', raw).status, 'invalid', String(raw));
    assert.equal(sanitizeMeasurements({ lengthCm: raw }).lengthCm, '');
  }
});

test('optional clearing and legacy records preserve valid notes without inventing missing sleeve length', () => {
  assert.deepEqual(parseMeasurement('lengthCm', '  '), { status: 'empty', value: '' });
  assert.deepEqual(sanitizeMeasurements({ lengthCm: '142', chestCm: '54.50', shoulderCm: '' }), {
    lengthCm: '142', chestCm: '54.5', shoulderCm: '', sleeveCm: '',
  });
  for (const raw of [null, undefined, [], '140']) {
    assert.deepEqual(sanitizeMeasurements(raw), { lengthCm: '', chestCm: '', shoulderCm: '', sleeveCm: '' });
  }
});
