/** Explicit error fields contradict a successful provider result envelope.
 * Do not infer failure from arbitrary prose, status labels or undocumented keys.
 */
export function hasExplicitProviderError(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const nonempty = (error: unknown): boolean => {
    if (error === undefined || error === null || error === false || error === 0) return false;
    if (typeof error === 'string') return error.trim().length > 0;
    if (Array.isArray(error)) return error.length > 0;
    if (typeof error === 'object') return Object.keys(error).length > 0;
    return true;
  };
  return ['error', 'errors'].some(key => Object.hasOwn(data, key) && nonempty(data[key]));
}
