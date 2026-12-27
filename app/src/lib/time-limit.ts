/** The longest a page or a server waits for an answer from the app's routes, an RPC or the rollup. Then it is an error like any other, never a wait without end. */
export const ANSWER_LIMIT_MS = 20_000;
/** For the app's routes that send a transaction and answer once it has confirmed (about half a minute at most), and for signing in to the rollup. */
export const CONFIRM_LIMIT_MS = 45_000;

/**
 * `fetch` that gives up after `ms`, the reading of the answer included. The one way the app asks for anything (eslint refuses a bare
 * `fetch`): a request nobody answers would otherwise hold its screen for ever. That it gave up says nothing about what the
 * other side did: after a send, find out (`sendSettled`, `sponsoredSend`).
 */
export function fetchInTime(input: RequestInfo | URL, init: RequestInit = {}, ms = ANSWER_LIMIT_MS, inner: typeof fetch = (...a) => fetch(...a)): Promise<Response> {
  const limit = new AbortController();
  const timer: unknown = setTimeout(() => limit.abort(new DOMException("The request timed out", "TimeoutError")), ms);
  // Node only: a script is not kept running by a limit nobody waits for any more.
  (timer as { unref?(): void }).unref?.();
  return inner(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit.signal]) : limit.signal });
}
