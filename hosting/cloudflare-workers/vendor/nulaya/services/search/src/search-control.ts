import {AccessError} from './network.ts';

const cancelled = () => new AccessError('provider-aborted', 'The search request was cancelled.');

/** One caller owns this signal/timer. It is never installed on a shared cache load. */
export function createSearchControl(options: {signal?: AbortSignal; deadlineAt?: number}) {
  if (options.deadlineAt === undefined) return {signal: options.signal, dispose() {}};
  if (!Number.isSafeInteger(options.deadlineAt) || options.deadlineAt < 0)
    throw new AccessError('invalid-deadline', 'The search deadline must be a valid timestamp.');
  const controller = new AbortController();
  const abort = () => controller.abort();
  const remaining = options.deadlineAt - Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (options.signal?.aborted || remaining <= 0) abort();
  else {
    options.signal?.addEventListener('abort', abort, {once: true});
    // Each provider already has a much shorter transport bound. Clamp only the
    // JS timer representation, not an upstream Retry-After or provider policy.
    timer = setTimeout(abort, Math.min(remaining, 2_147_483_647));
  }
  return {signal: controller.signal, dispose() {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }};
}

/** Refuse cancelled dispatch/publication while retaining producer lifetime.
 * Cooperative providers receive this signal and finish their cleanup/settlement
 * before admission is released. Legacy/injected transports that ignore signals
 * retain the caller's existing timeLimit; cancellation cannot force their I/O.
 */
export async function withSearchSignal<T>(load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw cancelled();
  const value = await load();
  if (signal?.aborted) throw cancelled();
  return value;
}
