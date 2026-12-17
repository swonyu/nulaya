/** Worker fetch adapter for one server-selected endpoint, never an arbitrary URL. */
export function fixedEndpointFetch(endpoint, transport = request => globalThis.fetch(request)) {
  const expected = new URL(endpoint);
  if (expected.protocol !== 'https:' || expected.username || expected.password || expected.search || expected.hash)
    throw new Error('Invalid fixed endpoint configuration.');
  return async (input, init) => {
    if (String(input) !== expected.href || init?.redirect !== 'error' || init.method !== 'POST')
      throw new Error('Invalid fixed endpoint request.');
    if (init.signal?.aborted) throw new Error('Fixed endpoint request cancelled.');
    // workerd does not implement redirect:error. Manual never follows Location;
    // refusing every redirect retains the original adapter's no-follow contract.
    const response = await transport(new Request(expected.href, {...init, redirect: 'manual'}));
    if (response.status >= 300 && response.status < 400 || response.redirected || response.url && response.url !== expected.href) {
      try {void response.body?.cancel().catch(() => {});} catch { /* No unbounded cleanup. */ }
      throw new Error('Fixed endpoint redirect refused.');
    }
    return response;
  };
}
