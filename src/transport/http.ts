/**
 * HTTP for the add-in: the platform's fetch with a time limit
 * (AbortSignal.timeout) and a limit on the body read. Redirects are not
 * followed (a redirect is a network error), as with the https.request the
 * add-in used before. Failures resolve as values, never reject.
 */
import type { HttpClient, HttpResult } from '../core/ports.js';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The global fetch, looked up when called. */
const globalFetch: Fetch = (url, init) => fetch(url, init);

/** The failure as a result. */
function describeFailure(error: unknown): HttpResult {
  if (error instanceof TooLarge) {
    return {
      ok: false,
      error: 'too-large',
      detail: 'the response is too large',
    };
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return { ok: false, error: 'timeout', detail: 'no response in time' };
  }
  if (!(error instanceof Error)) {
    return { ok: false, error: 'network', detail: String(error) };
  }
  // fetch rejects with a TypeError whose cause names the network error
  // (a cause without a message adds nothing).
  const detail =
    error.cause instanceof Error && error.cause.message !== ''
      ? error.cause.message
      : error.message;
  return { ok: false, error: 'network', detail };
}

/** Thrown when a response body is larger than allowed. */
class TooLarge extends Error {}

/** The body as text, failing once it is larger than maxBytes. */
async function readBody(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new TooLarge();
  }
  if (response.body === null) return '';
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  // Node's body stream yields Uint8Array chunks.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new TooLarge();
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** An HttpClient over fetch; tests pass their own fetch. */
export function createHttpClient(fetchImpl: Fetch = globalFetch): HttpClient {
  return {
    async get(url, { headers, timeoutMs, signal, maxBytes }) {
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal:
            signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
        });
        return {
          ok: true,
          status: response.status,
          body: await readBody(response, maxBytes),
          // Headers iterates with lower-case names.
          headers: Object.fromEntries(response.headers),
        };
      } catch (error) {
        return describeFailure(error);
      }
    },
  };
}
