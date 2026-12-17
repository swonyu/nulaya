import { normalizeDigits } from '../../../../packages/core/index.ts';

/** Bounds for optional garment notes, not a recommendation for a person's size. */
export const MEASUREMENT_BOUNDS = {
  lengthCm: { min: 30, max: 220 },
  chestCm: { min: 20, max: 150 },
  shoulderCm: { min: 20, max: 120 },
  sleeveCm: { min: 10, max: 150 },
} as const;

export type MeasurementKey = keyof typeof MEASUREMENT_BOUNDS;
export type Measurements = { [Key in MeasurementKey]: string };
export type MeasurementParse =
  | { status: 'empty'; value: '' }
  | { status: 'invalid' }
  | { status: 'valid'; value: string; centimeters: number };

/** Parse the complete entry. Never turn an oversized or malformed note into a different value. */
export function parseMeasurement(key: MeasurementKey, raw: unknown): MeasurementParse {
  if (typeof raw !== 'string') return { status: 'invalid' };
  const text = raw.trim();
  if (!text) return { status: 'empty', value: '' };
  if (text.length > 6) return { status: 'invalid' };
  const normalized = normalizeDigits(text).replace(/[٫,]/g, '.');
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(normalized)) return { status: 'invalid' };
  const centimeters = Number(normalized);
  const bounds = MEASUREMENT_BOUNDS[key];
  if (!Number.isFinite(centimeters) || centimeters < bounds.min || centimeters > bounds.max) {
    return { status: 'invalid' };
  }
  return { status: 'valid', value: String(centimeters), centimeters };
}

/** One boundary for restored state, edits and product-page display; legacy missing fields stay blank. */
export function sanitizeMeasurements(value: unknown): Measurements {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const field = (key: MeasurementKey) => {
    const parsed = parseMeasurement(key, source[key]);
    return parsed.status === 'valid' ? parsed.value : '';
  };
  return {
    lengthCm: field('lengthCm'),
    chestCm: field('chestCm'),
    shoulderCm: field('shoulderCm'),
    sleeveCm: field('sleeveCm'),
  };
}
