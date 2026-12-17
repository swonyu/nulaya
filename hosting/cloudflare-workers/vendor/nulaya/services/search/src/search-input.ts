import {AccessError} from './network.ts';

/** POST is an explicit transport choice. Validate without constructing a query-bearing URL. */
export function searchPostParams(body: Record<string, unknown>): URLSearchParams {
  const keys = ['q', 'language', 'page', 'source', 'catalog'];
  if (Object.keys(body).some(key => !keys.includes(key)))
    throw new AccessError('invalid-search-body', 'Unsupported search parameter.');
  if (typeof body.q !== 'string') throw new AccessError('invalid-query', 'Provide a search query.');
  const params = new URLSearchParams({q: body.q});
  for (const key of ['language', 'source', 'catalog'] as const) {
    if (Object.hasOwn(body, key)) {
      if (typeof body[key] !== 'string') throw new AccessError('invalid-' + key, 'Invalid search parameter.');
      params.set(key, body[key]);
    }
  }
  if (Object.hasOwn(body, 'page')) {
    if (typeof body.page !== 'number' || !Number.isInteger(body.page))
      throw new AccessError('invalid-page', 'Page must be an integer.');
    params.set('page', String(body.page));
  }
  if (params.has('catalog') && params.get('catalog') !== 'merchant-v1')
    throw new AccessError('invalid-catalog', 'Unsupported catalog option.');
  return params;
}
